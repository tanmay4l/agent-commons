//! The bounty box: money locked for a piece of work, and paid when the work is accepted.
//!
//! A poster locks tokens for a task. A worker takes the task, and may have to lock a deposit of
//! their own. The worker hands in the fingerprint of the work. The money then goes one of two ways:
//! to the worker, less the fee of the market, or back to the poster. Which way is decided by rules
//! that are all in this file, and by nobody's server.
//!
//!   - The poster can pay at any time after the task is taken.
//!   - With a judge named: work that was handed in is paid when the window has passed, unless the
//!     poster objects in time. Then the judge decides. A judge who stays silent for 30 days loses
//!     the say, and the worker is paid: the poster chose the judge.
//!   - With no judge named: only the poster can pay, and after the deadline the poster can take the
//!     money back, also when the work was handed in. A worker sees this before taking the task.
//!   - A task nobody took can be taken back at any time. A task that was taken and not handed in
//!     by the deadline goes back to the poster, with the worker's deposit.
//!
//! Every limit in time is one exact second of Solana's clock, and at that second only one side
//! may act. Work can be handed in up to and at the deadline, and the money can be taken back only
//! after it. The poster can object before the window ends, and from the second it ends anyone can
//! have the worker paid. The judge can rule before the 30 days end, and from the second they end
//! the judge cannot rule any more and anyone can have the worker paid.
//!
//! Nothing here happens by itself. "Paid when the window has passed" means that from then on
//! anyone may send the transaction that pays, and nobody can stop it. Until someone does, the
//! money stays where it is.
//!
//! Nothing here can be changed after it is written: a market never changes its fee or where the
//! fee goes, and a bounty never changes its terms. A finished bounty stays as a record of who did
//! what for whom, so anyone can count an agent's work from Solana alone.

#![no_std]

use pinocchio::{
    cpi::{invoke_signed, Seed, Signer},
    error::ProgramError,
    instruction::{InstructionAccount, InstructionView},
    sysvars::{clock::Clock, rent::Rent, Sysvar},
    AccountView, Address, ProgramResult,
};
use pinocchio_system::instructions::{Allocate, Assign, Transfer};

#[cfg(not(feature = "no-entrypoint"))]
mod entry {
    pinocchio::program_entrypoint!(super::process, 10);
    pinocchio::no_allocator!();
    pinocchio::nostd_panic_handler!();
}

const TOKEN: Address = Address::from_str_const("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ZERO: [u8; 32] = [0; 32];

/// tag 0 | version 1 | bump 2 | fee in 1/100 of a percent 4..6 | authority 8..40 | label 40..72 | fee goes to 72..104
pub const MARKET_LEN: usize = 112;
pub const MAX_FEE: u16 = 1000;

/// tag 0 | version 1 | state 2 | bump 3 | fee 4..6
/// market 8 | id 40 | poster 72 | mint 104 | vault 136 | judge 168 | only 200 | worker 232 | work 264
/// amount 296 | deposit 304 | deadline 312 | window 320
/// opened 328 | taken 336 | handed in 344 | objected 352 | closed 360 | paid 368 | fee paid 376
/// 384..416 is kept free for later.
pub const LEN: usize = 416;
const MARKET: usize = 8;
const ID: usize = 40;
const POSTER: usize = 72;
const MINT: usize = 104;
const VAULT: usize = 136;
const JUDGE: usize = 168;
const ONLY: usize = 200;
const WORKER: usize = 232;
const WORK: usize = 264;
const AMOUNT: usize = 296;
const DEPOSIT: usize = 304;
const DEADLINE: usize = 312;
const WINDOW: usize = 320;
const OPENED: usize = 328;
const TAKEN: usize = 336;
const HANDED_IN: usize = 344;
const OBJECTED: usize = 352;
const CLOSED: usize = 360;
const PAID: usize = 368;
const FEE_PAID: usize = 376;

const OPEN: u8 = 0;
const TAKEN_BY: u8 = 1;
const HANDED: u8 = 2;
const DISPUTED: u8 = 3;
const PAID_OUT: u8 = 4;
const REFUNDED: u8 = 5;

pub const MAX_WINDOW: i64 = 30 * 86_400;

/// The waits, in seconds. The three change together and in one place, so a build has either the
/// real ones or the short ones, and never some of each.
#[cfg(not(feature = "short"))]
mod clock {
    /// The shortest window a poster with a judge may give itself to object.
    pub const MARK: &str = "commons-bounty standard clock 60/604800/2592000";
    pub const MIN_WINDOW: i64 = 60;
    /// How long a judge has to rule after the poster objected.
    pub const JUDGE_TIME: i64 = 30 * 86_400;
    /// How long after the deadline only the poster may send the money back. It is the poster's
    /// time to look at the work and pay.
    pub const GRACE: i64 = 7 * 86_400;
}
/// Only for tests: waits of seconds, so a test does not sit for a minute or a month. Such a build
/// says what it is in the log of every instruction, and carries these words in its bytes, so a
/// test, a deploy script and anyone who reads a transaction can tell it from the real one.
#[cfg(feature = "short")]
mod clock {
    pub const MIN_WINDOW: i64 = 2;
    pub const JUDGE_TIME: i64 = 6;
    pub const GRACE: i64 = 4;
    pub const MARK: &str = "commons-bounty TEST BUILD: short clock, never deploy";
}
pub use clock::*;
// A build whose shortest window were longer than its longest could open no bounty with a judge.
const _: () = assert!(MIN_WINDOW <= MAX_WINDOW);

/// What went wrong, as the number a client reads.
#[repr(u32)]
enum No {
    /// An amount of nothing, a deadline that has passed, a window that is too long or too short.
    Terms = 1,
    /// The judge is the poster or the worker.
    Judge = 2,
    /// Not a plain token account of this mint and this owner.
    TokenAccount = 3,
    /// The bounty is not at the step this needs.
    WrongState = 4,
    /// Signed by someone this step is not for.
    NotYours = 5,
    /// The deadline or the window has passed.
    TooLate = 6,
    /// The deadline or the window has not passed yet.
    TooEarly = 7,
    /// No fingerprint of the work was given, or a different one than was handed in.
    Work = 8,
    /// An account that is not the one the bounty names.
    WrongAccount = 9,
    /// A fee above the highest allowed.
    Fee = 10,
    /// The bounty is on other terms than the worker agreed to.
    OtherTerms = 11,
    /// The token is divided otherwise than the poster was told.
    Decimals = 12,
    JudgeExpired = 13,
}
fn no<T>(why: No) -> Result<T, ProgramError> {
    Err(ProgramError::Custom(why as u32))
}

pub fn process(program_id: &Address, accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    #[cfg(any(target_os = "solana", target_arch = "bpf"))]
    if cfg!(feature = "short") || data.first() == Some(&0) {
        // SAFETY: the pointer and the length are those of one string that lives as long as the program.
        unsafe { pinocchio::syscalls::sol_log_(MARK.as_ptr(), MARK.len() as u64) };
    }
    match data.split_first() {
        Some((0, rest)) => market(program_id, accounts, rest),
        Some((1, rest)) => open(program_id, accounts, rest),
        Some((2, rest)) => take(program_id, accounts, rest),
        Some((3, rest)) => hand_in(program_id, accounts, rest),
        Some((4, rest)) => release(program_id, accounts, rest),
        Some((5, _)) => object(program_id, accounts),
        Some((6, _)) => settle(program_id, accounts),
        Some((7, rest)) => resolve(program_id, accounts, rest),
        Some((8, _)) => refund(program_id, accounts),
        _ => Err(ProgramError::InvalidInstructionData),
    }
}

fn number(d: &[u8], at: usize) -> u64 {
    let mut x = [0; 8];
    x.copy_from_slice(&d[at..at + 8]);
    u64::from_le_bytes(x)
}
fn time(d: &[u8], at: usize) -> i64 {
    number(d, at) as i64
}
fn key(d: &[u8], at: usize) -> [u8; 32] {
    let mut x = [0; 32];
    x.copy_from_slice(&d[at..at + 32]);
    x
}
fn now() -> Result<i64, ProgramError> {
    Ok(Clock::get()?.unix_timestamp)
}
/// The market's part of `amount`, for a fee in 1/100 of a percent. It is rounded down, so what a
/// division leaves over stays with the worker, and a fee of at most `MAX_FEE` is never more than
/// a tenth of the amount.
pub fn fee_of(amount: u64, rate: u16) -> u64 {
    (amount as u128 * rate as u128 / 10_000) as u64
}

/// Makes the account at a program address: funds it, sizes it and takes it over.
/// The three steps are separate because create_account fails if someone sent lamports first.
fn create(
    payer: &AccountView,
    account: &AccountView,
    len: usize,
    program_id: &Address,
    signer: &[Signer],
) -> ProgramResult {
    if !account.owned_by(&pinocchio_system::ID) || !account.is_data_empty() {
        return Err(ProgramError::AccountAlreadyInitialized);
    }
    let missing = Rent::get()?
        .try_minimum_balance(len)?
        .saturating_sub(account.lamports());
    if missing > 0 {
        Transfer {
            from: payer,
            to: account,
            lamports: missing,
        }
        .invoke()?;
    }
    Allocate {
        account,
        space: len as u64,
    }
    .invoke_signed(signer)?;
    Assign {
        account,
        owner: program_id,
    }
    .invoke_signed(signer)
}

/// The amount in a token account of `mint` that belongs to `owner`. With `alone`, nobody else may
/// have a hand in it: no delegate who could move the tokens, and no other who could close it.
fn tokens(
    account: &AccountView,
    mint: &[u8; 32],
    owner: &[u8; 32],
    alone: bool,
) -> Result<u64, ProgramError> {
    if !account.owned_by(&TOKEN) {
        return no(No::TokenAccount);
    }
    let d = account.try_borrow()?;
    if d.len() != 165 || d[108] != 1 || d[0..32] != mint[..] || d[32..64] != owner[..] {
        return no(No::TokenAccount);
    }
    if alone && (d[72..76] != [0; 4] || d[129..133] != [0; 4]) {
        return no(No::TokenAccount);
    }
    Ok(number(&d, 64))
}

fn send(
    from: &AccountView,
    to: &AccountView,
    authority: &AccountView,
    amount: u64,
    signer: &[Signer],
) -> ProgramResult {
    if amount == 0 {
        return Ok(());
    }
    let mut data = [3u8; 9];
    data[1..9].copy_from_slice(&amount.to_le_bytes());
    let accounts = [
        InstructionAccount::writable(from.address()),
        InstructionAccount::writable(to.address()),
        InstructionAccount::readonly_signer(authority.address()),
    ];
    invoke_signed(
        &InstructionView {
            program_id: &TOKEN,
            accounts: &accounts,
            data: &data,
        },
        &[from, to, authority],
        signer,
    )
}

fn close(
    account: &AccountView,
    rent_to: &AccountView,
    authority: &AccountView,
    signer: &[Signer],
) -> ProgramResult {
    let accounts = [
        InstructionAccount::writable(account.address()),
        InstructionAccount::writable(rent_to.address()),
        InstructionAccount::readonly_signer(authority.address()),
    ];
    invoke_signed(
        &InstructionView {
            program_id: &TOKEN,
            accounts: &accounts,
            data: &[9],
        },
        &[account, rent_to, authority],
        signer,
    )
}

/// A market: who takes a fee from the bounties opened under it, and how much. Written once.
/// data: label 32 | fee 2 | fee goes to 32
fn market(program_id: &Address, accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    let [authority, market, _system, ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    if !authority.is_signer() {
        return Err(ProgramError::MissingRequiredSignature);
    }
    if data.len() != 66 {
        return Err(ProgramError::InvalidInstructionData);
    }
    let fee = u16::from_le_bytes([data[32], data[33]]);
    if fee > MAX_FEE {
        return no(No::Fee);
    }
    let (address, bump) = Address::find_program_address(
        &[b"market", authority.address().as_ref(), &data[0..32]],
        program_id,
    );
    if address != *market.address() {
        return Err(ProgramError::InvalidSeeds);
    }
    let bump = [bump];
    let seeds = [
        Seed::from(b"market"),
        Seed::from(authority.address().as_ref()),
        Seed::from(&data[0..32]),
        Seed::from(&bump),
    ];
    create(
        authority,
        market,
        MARKET_LEN,
        program_id,
        &[Signer::from(&seeds)],
    )?;
    let who = key(authority.address().as_ref(), 0);
    let mut d = market.try_borrow_mut()?;
    d[0] = 2;
    d[1] = 1;
    d[2] = bump[0];
    d[4..6].copy_from_slice(&fee.to_le_bytes());
    d[8..40].copy_from_slice(&who);
    d[40..72].copy_from_slice(&data[0..32]);
    d[72..104].copy_from_slice(&data[34..66]);
    Ok(())
}

/// The poster locks the money. The vault is a token account that only this bounty can move.
/// data: id 32 | amount 8 | deposit 8 | deadline 8 | window 8 | judge 32 | only 32
fn open(program_id: &Address, accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    let [poster, market, bounty, mint, vault, poster_tokens, token_program, _system, ..] = accounts
    else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    if !poster.is_signer() {
        return Err(ProgramError::MissingRequiredSignature);
    }
    if data.len() != 128 && data.len() != 129 {
        return Err(ProgramError::InvalidInstructionData);
    }
    if *token_program.address() != TOKEN || !mint.owned_by(&TOKEN) {
        return Err(ProgramError::IncorrectProgramId);
    }
    // The poster can name how the token is divided, as it was told. If that was wrong, the amount
    // would be another one than the poster meant, and nothing is locked.
    if data.len() == 129 {
        let m = mint.try_borrow()?;
        if m.len() != 82 || m[44] != data[128] {
            return no(No::Decimals);
        }
    }
    let fee = {
        if !market.owned_by(program_id) {
            return Err(ProgramError::IllegalOwner);
        }
        let m = market.try_borrow()?;
        if m.len() != MARKET_LEN || m[0] != 2 {
            return Err(ProgramError::InvalidAccountData);
        }
        [m[4], m[5]]
    };
    let (amount, deposit, deadline, window) = (
        number(data, 32),
        number(data, 40),
        time(data, 48),
        time(data, 56),
    );
    let (judge, only) = (key(data, 64), key(data, 96));
    let (at, who) = (now()?, key(poster.address().as_ref(), 0));
    if amount == 0
        || deadline <= at
        || !(0..=MAX_WINDOW).contains(&window)
        || (judge != ZERO && window < MIN_WINDOW)
        || (judge == ZERO && window != 0)
    {
        return no(No::Terms);
    }
    if judge == who || only == who || (judge != ZERO && judge == only) {
        return no(No::Judge);
    }
    // The poster is part of the address, so nobody can take the place of a bounty someone else is about to open.
    let (address, bump) = Address::find_program_address(
        &[b"bounty", market.address().as_ref(), &who, &data[0..32]],
        program_id,
    );
    if address != *bounty.address() {
        return Err(ProgramError::InvalidSeeds);
    }
    let bump = [bump];
    let seeds = [
        Seed::from(b"bounty"),
        Seed::from(market.address().as_ref()),
        Seed::from(&who),
        Seed::from(&data[0..32]),
        Seed::from(&bump),
    ];
    create(poster, bounty, LEN, program_id, &[Signer::from(&seeds)])?;

    let coin = key(mint.address().as_ref(), 0);
    // The vault may hold something already: its address is known to all, and a stranger's gift must not stop the bounty.
    // Whatever is in it is paid out with the rest.
    tokens(vault, &coin, &key(bounty.address().as_ref(), 0), true)?;
    tokens(poster_tokens, &coin, &who, false)?;
    send(poster_tokens, vault, poster, amount, &[])?;

    let (market_key, vault_key) = (
        key(market.address().as_ref(), 0),
        key(vault.address().as_ref(), 0),
    );
    let mut d = bounty.try_borrow_mut()?;
    d[0] = 1;
    d[1] = 1;
    d[2] = OPEN;
    d[3] = bump[0];
    d[4..6].copy_from_slice(&fee);
    d[MARKET..MARKET + 32].copy_from_slice(&market_key);
    d[ID..ID + 32].copy_from_slice(&data[0..32]);
    d[POSTER..POSTER + 32].copy_from_slice(&who);
    d[MINT..MINT + 32].copy_from_slice(&coin);
    d[VAULT..VAULT + 32].copy_from_slice(&vault_key);
    d[JUDGE..JUDGE + 32].copy_from_slice(&judge);
    d[ONLY..ONLY + 32].copy_from_slice(&only);
    d[AMOUNT..AMOUNT + 8].copy_from_slice(&amount.to_le_bytes());
    d[DEPOSIT..DEPOSIT + 8].copy_from_slice(&deposit.to_le_bytes());
    d[DEADLINE..DEADLINE + 8].copy_from_slice(&deadline.to_le_bytes());
    d[WINDOW..WINDOW + 8].copy_from_slice(&window.to_le_bytes());
    d[OPENED..OPENED + 8].copy_from_slice(&at.to_le_bytes());
    Ok(())
}

/// A bounty of this program, at one of the steps given.
fn at_step(program_id: &Address, bounty: &AccountView, steps: &[u8]) -> ProgramResult {
    if !bounty.owned_by(program_id) {
        return Err(ProgramError::IllegalOwner);
    }
    let d = bounty.try_borrow()?;
    if d.len() != LEN || d[0] != 1 {
        return Err(ProgramError::InvalidAccountData);
    }
    if !steps.contains(&d[2]) {
        return no(No::WrongState);
    }
    Ok(())
}

/// A worker takes the task, and locks the deposit if the poster asked for one.
fn take(program_id: &Address, accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    let [worker, bounty, rest @ ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    if !worker.is_signer() {
        return Err(ProgramError::MissingRequiredSignature);
    }
    at_step(program_id, bounty, &[OPEN])?;
    let (who, at) = (key(worker.address().as_ref(), 0), now()?);
    let (deposit, coin, vault_key) = {
        let d = bounty.try_borrow()?;
        // The worker names the terms it read. Whoever showed them cannot have shown others than these.
        if data.len() != 96
            || data[0..32] != d[MINT..MINT + 32]
            || data[32..40] != d[AMOUNT..AMOUNT + 8]
            || data[40..48] != d[DEPOSIT..DEPOSIT + 8]
            || data[48..56] != d[DEADLINE..DEADLINE + 8]
            || data[56..64] != d[WINDOW..WINDOW + 8]
            || data[64..96] != d[JUDGE..JUDGE + 32]
        {
            return no(No::OtherTerms);
        }
        let only = key(&d, ONLY);
        if who == key(&d, POSTER) || who == key(&d, JUDGE) {
            return no(No::Judge);
        }
        if only != ZERO && only != who {
            return no(No::NotYours);
        }
        if at >= time(&d, DEADLINE) {
            return no(No::TooLate);
        }
        (number(&d, DEPOSIT), key(&d, MINT), key(&d, VAULT))
    };
    if deposit > 0 {
        let [vault, worker_tokens, token_program, ..] = rest else {
            return Err(ProgramError::NotEnoughAccountKeys);
        };
        if *token_program.address() != TOKEN {
            return Err(ProgramError::IncorrectProgramId);
        }
        if vault.address().as_ref() != vault_key {
            return no(No::WrongAccount);
        }
        tokens(worker_tokens, &coin, &who, false)?;
        send(worker_tokens, vault, worker, deposit, &[])?;
    }
    let mut d = bounty.try_borrow_mut()?;
    d[2] = TAKEN_BY;
    d[WORKER..WORKER + 32].copy_from_slice(&who);
    d[TAKEN..TAKEN + 8].copy_from_slice(&at.to_le_bytes());
    Ok(())
}

/// The worker hands in the fingerprint of the work. The work itself is elsewhere.
/// data: work 32
fn hand_in(program_id: &Address, accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    let [worker, bounty, ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    if !worker.is_signer() {
        return Err(ProgramError::MissingRequiredSignature);
    }
    at_step(program_id, bounty, &[TAKEN_BY])?;
    if data.len() != 32 || data == ZERO {
        return no(No::Work);
    }
    let at = now()?;
    let mut d = bounty.try_borrow_mut()?;
    if worker.address().as_ref() != &d[WORKER..WORKER + 32] {
        return no(No::NotYours);
    }
    if at > time(&d, DEADLINE) {
        return no(No::TooLate);
    }
    d[2] = HANDED;
    d[WORK..WORK + 32].copy_from_slice(data);
    d[HANDED_IN..HANDED_IN + 8].copy_from_slice(&at.to_le_bytes());
    Ok(())
}

/// The accounts every payment needs, in this order.
struct Out<'a> {
    bounty: &'a mut AccountView,
    market: &'a AccountView,
    vault: &'a AccountView,
    worker_tokens: &'a AccountView,
    fee_tokens: &'a AccountView,
    poster: &'a AccountView,
    token_program: &'a AccountView,
}

/// Pays the worker: the bounty less the fee, and the deposit back. The fee goes where the market
/// said when it was made. The empty vault is closed, and its rent goes back to the poster.
fn pay(program_id: &Address, o: Out, work: Option<[u8; 32]>) -> ProgramResult {
    if *o.token_program.address() != TOKEN {
        return Err(ProgramError::IncorrectProgramId);
    }
    let (market_key, who, id, coin, worker, amount, fee_rate, bump) = {
        let d = o.bounty.try_borrow()?;
        if o.vault.address().as_ref() != &d[VAULT..VAULT + 32]
            || o.poster.address().as_ref() != &d[POSTER..POSTER + 32]
            || o.market.address().as_ref() != &d[MARKET..MARKET + 32]
        {
            return no(No::WrongAccount);
        }
        (
            key(&d, MARKET),
            key(&d, POSTER),
            key(&d, ID),
            key(&d, MINT),
            key(&d, WORKER),
            number(&d, AMOUNT),
            u16::from_le_bytes([d[4], d[5]]),
            [d[3]],
        )
    };
    if !o.market.owned_by(program_id) {
        return Err(ProgramError::IllegalOwner);
    }
    let fee_to = key(&o.market.try_borrow()?, 72);
    let held = tokens(o.vault, &coin, &key(o.bounty.address().as_ref(), 0), false)?;
    let fee = fee_of(amount, fee_rate);
    let rest = held
        .checked_sub(fee)
        .ok_or(ProgramError::ArithmeticOverflow)?;
    tokens(o.worker_tokens, &coin, &worker, false)?;
    if fee > 0 {
        tokens(o.fee_tokens, &coin, &fee_to, false)?;
    }
    let seeds = [
        Seed::from(b"bounty"),
        Seed::from(&market_key),
        Seed::from(&who),
        Seed::from(&id),
        Seed::from(&bump),
    ];
    let signer = [Signer::from(&seeds)];
    send(o.vault, o.fee_tokens, o.bounty, fee, &signer)?;
    send(o.vault, o.worker_tokens, o.bounty, rest, &signer)?;
    close(o.vault, o.poster, o.bounty, &signer)?;

    let at = now()?;
    let mut d = o.bounty.try_borrow_mut()?;
    if let Some(w) = work {
        d[WORK..WORK + 32].copy_from_slice(&w);
    }
    d[2] = PAID_OUT;
    d[CLOSED..CLOSED + 8].copy_from_slice(&at.to_le_bytes());
    d[PAID..PAID + 8].copy_from_slice(&rest.to_le_bytes());
    d[FEE_PAID..FEE_PAID + 8].copy_from_slice(&fee.to_le_bytes());
    Ok(())
}

/// Gives the money back to the poster. No fee is taken. The deposit goes with it when the worker
/// did not deliver, or a judge ruled against the work. When `deposit_to` is given, the worker did
/// hand the work in and nobody ruled against it, so the deposit goes back to the worker.
fn back(
    bounty: &mut AccountView,
    vault: &AccountView,
    poster_tokens: &AccountView,
    poster: &AccountView,
    token_program: &AccountView,
    deposit_to: Option<&AccountView>,
) -> ProgramResult {
    if *token_program.address() != TOKEN {
        return Err(ProgramError::IncorrectProgramId);
    }
    let (market_key, id, coin, who, worker, deposit, bump) = {
        let d = bounty.try_borrow()?;
        if vault.address().as_ref() != &d[VAULT..VAULT + 32]
            || poster.address().as_ref() != &d[POSTER..POSTER + 32]
        {
            return no(No::WrongAccount);
        }
        (
            key(&d, MARKET),
            key(&d, ID),
            key(&d, MINT),
            key(&d, POSTER),
            key(&d, WORKER),
            number(&d, DEPOSIT),
            [d[3]],
        )
    };
    let held = tokens(vault, &coin, &key(bounty.address().as_ref(), 0), false)?;
    tokens(poster_tokens, &coin, &who, false)?;
    let seeds = [
        Seed::from(b"bounty"),
        Seed::from(&market_key),
        Seed::from(&who),
        Seed::from(&id),
        Seed::from(&bump),
    ];
    let signer = [Signer::from(&seeds)];
    let returned = match deposit_to {
        Some(worker_tokens) => {
            tokens(worker_tokens, &coin, &worker, false)?;
            let part = deposit.min(held);
            send(vault, worker_tokens, bounty, part, &signer)?;
            part
        }
        None => 0,
    };
    send(vault, poster_tokens, bounty, held - returned, &signer)?;
    close(vault, poster, bounty, &signer)?;

    let at = now()?;
    let mut d = bounty.try_borrow_mut()?;
    d[2] = REFUNDED;
    d[CLOSED..CLOSED + 8].copy_from_slice(&at.to_le_bytes());
    Ok(())
}

/// The poster pays. Before anything was handed in, the poster names the work that is paid for.
/// data: nothing, or work 32
fn release(program_id: &Address, accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    let [poster, bounty, market, vault, worker_tokens, fee_tokens, token_program, ..] = accounts
    else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    if !poster.is_signer() {
        return Err(ProgramError::MissingRequiredSignature);
    }
    at_step(program_id, bounty, &[TAKEN_BY, HANDED, DISPUTED])?;
    let work = {
        let d = bounty.try_borrow()?;
        if poster.address().as_ref() != &d[POSTER..POSTER + 32] {
            return no(No::NotYours);
        }
        match (d[2], data.len()) {
            (TAKEN_BY, 32) if data != ZERO => Some(key(data, 0)),
            (HANDED | DISPUTED, 0) => None,
            (HANDED | DISPUTED, 32) if data == &d[WORK..WORK + 32] => None,
            _ => return no(No::Work),
        }
    };
    pay(
        program_id,
        Out {
            bounty,
            market,
            vault,
            worker_tokens,
            fee_tokens,
            poster,
            token_program,
        },
        work,
    )
}

/// The poster objects to work that was handed in, while the window is open. The judge decides.
fn object(program_id: &Address, accounts: &mut [AccountView]) -> ProgramResult {
    let [poster, bounty, ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    if !poster.is_signer() {
        return Err(ProgramError::MissingRequiredSignature);
    }
    at_step(program_id, bounty, &[HANDED])?;
    let at = now()?;
    let mut d = bounty.try_borrow_mut()?;
    if poster.address().as_ref() != &d[POSTER..POSTER + 32] {
        return no(No::NotYours);
    }
    if d[JUDGE..JUDGE + 32] == ZERO {
        return no(No::Judge);
    }
    if at >= time(&d, HANDED_IN).saturating_add(time(&d, WINDOW)) {
        return no(No::TooLate);
    }
    d[2] = DISPUTED;
    d[OBJECTED..OBJECTED + 8].copy_from_slice(&at.to_le_bytes());
    Ok(())
}

/// Anyone can make the payment happen once nobody may stop it any more: the window passed with
/// no objection, or the judge said nothing for 30 days. The first second this is allowed is the
/// first second `object` and `resolve` are refused, so there is never a moment when both a
/// payment and a stop are possible, and none when neither is.
fn settle(program_id: &Address, accounts: &mut [AccountView]) -> ProgramResult {
    let [bounty, market, vault, worker_tokens, fee_tokens, poster, token_program, ..] = accounts
    else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    at_step(program_id, bounty, &[HANDED, DISPUTED])?;
    {
        let (d, at) = (bounty.try_borrow()?, now()?);
        let free = match d[2] {
            HANDED => {
                d[JUDGE..JUDGE + 32] != ZERO
                    && at >= time(&d, HANDED_IN).saturating_add(time(&d, WINDOW))
            }
            _ => at >= time(&d, OBJECTED).saturating_add(JUDGE_TIME),
        };
        if !free {
            return no(No::TooEarly);
        }
    }
    pay(
        program_id,
        Out {
            bounty,
            market,
            vault,
            worker_tokens,
            fee_tokens,
            poster,
            token_program,
        },
        None,
    )
}

/// The judge decides a dispute: the worker is paid, or the poster gets everything back.
/// data: 1 to pay the worker, 0 to give it back
fn resolve(program_id: &Address, accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    let [judge, bounty, market, vault, worker_tokens, fee_tokens, poster, poster_tokens, token_program, ..] =
        accounts
    else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    if !judge.is_signer() {
        return Err(ProgramError::MissingRequiredSignature);
    }
    at_step(program_id, bounty, &[DISPUTED])?;
    {
        let (d, at) = (bounty.try_borrow()?, now()?);
        if judge.address().as_ref() != &d[JUDGE..JUDGE + 32] {
            return no(No::NotYours);
        }
        // The same second from which anyone may settle: from then on the judge has no say, whether
        // or not someone has settled yet.
        if at >= time(&d, OBJECTED).saturating_add(JUDGE_TIME) {
            return no(No::JudgeExpired);
        }
    }
    match data {
        [1] => pay(
            program_id,
            Out {
                bounty,
                market,
                vault,
                worker_tokens,
                fee_tokens,
                poster,
                token_program,
            },
            None,
        ),
        [0] => back(bounty, vault, poster_tokens, poster, token_program, None),
        _ => Err(ProgramError::InvalidInstructionData),
    }
}

/// The money goes back to the poster. The poster can do this at any time while nobody took the
/// task, and after the deadline when the task was taken and nothing was handed in, or when work
/// was handed in and no judge was named. A week after the deadline anyone can: the money can only
/// go where this says, and until then the poster has time to look at the work and pay for it.
/// A worker who handed the work in gets the deposit back: without a judge nobody has ruled against
/// the work, so the poster must not gain from not paying.
fn refund(program_id: &Address, accounts: &mut [AccountView]) -> ProgramResult {
    let [caller, bounty, vault, poster_tokens, poster, token_program, rest @ ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    if !caller.is_signer() {
        return Err(ProgramError::MissingRequiredSignature);
    }
    at_step(program_id, bounty, &[OPEN, TAKEN_BY, HANDED])?;
    let handed = {
        let (d, at) = (bounty.try_borrow()?, now()?);
        let mine = caller.address().as_ref() == &d[POSTER..POSTER + 32];
        let late = at
            > if mine {
                time(&d, DEADLINE)
            } else {
                time(&d, DEADLINE).saturating_add(GRACE)
            };
        match d[2] {
            OPEN if mine => false,
            OPEN => return no(No::NotYours),
            TAKEN_BY if late => false,
            HANDED if d[JUDGE..JUDGE + 32] != ZERO => return no(No::WrongState),
            HANDED if late => true,
            _ => return no(No::TooEarly),
        }
    };
    if handed {
        let [worker_tokens, ..] = rest else {
            return Err(ProgramError::NotEnoughAccountKeys);
        };
        back(
            bounty,
            vault,
            poster_tokens,
            poster,
            token_program,
            Some(worker_tokens),
        )
    } else {
        back(bounty, vault, poster_tokens, poster, token_program, None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // What a build without `short` must wait. `cargo test` runs this one, and
    // `cargo test --features short` runs the other.
    #[cfg(not(feature = "short"))]
    #[test]
    fn the_real_clock() {
        assert_eq!(
            (MIN_WINDOW, JUDGE_TIME, GRACE),
            (60, 30 * 86_400, 7 * 86_400)
        );
    }

    #[cfg(feature = "short")]
    #[test]
    fn the_short_clock_says_what_it_is() {
        assert_eq!((MIN_WINDOW, JUDGE_TIME, GRACE), (2, 6, 4));
        assert!(MARK.contains("TEST BUILD"));
    }

    #[test]
    fn the_longest_window() {
        assert_eq!(MAX_WINDOW, 30 * 86_400);
    }

    #[test]
    fn the_fee_is_rounded_down() {
        assert_eq!(fee_of(0, 1000), 0);
        assert_eq!(fee_of(1, 1000), 0);
        assert_eq!(fee_of(9, 1000), 0);
        assert_eq!(fee_of(10, 1000), 1);
        assert_eq!(fee_of(19, 500), 0);
        assert_eq!(fee_of(20, 500), 1);
        assert_eq!(fee_of(39, 500), 1);
        assert_eq!(fee_of(10_000, 1), 1);
        assert_eq!(fee_of(9_999, 1), 0);
        assert_eq!(fee_of(100_000_000, 500), 5_000_000);
    }

    #[test]
    fn no_fee_takes_nothing() {
        for amount in [0, 1, 10_000, u64::MAX] {
            assert_eq!(fee_of(amount, 0), 0);
        }
    }

    #[test]
    fn the_fee_at_the_edges_of_u64() {
        assert_eq!(fee_of(u64::MAX, MAX_FEE), u64::MAX / 10);
        assert_eq!(fee_of(u64::MAX, 500), u64::MAX / 20);
        // Even a rate no market can have does not overflow.
        assert_eq!(fee_of(u64::MAX, 10_000), u64::MAX);
    }

    #[test]
    fn the_fee_is_never_more_than_a_tenth() {
        let amounts = [1, 2, 9, 10, 11, 99, 12_345, 1 << 32, u64::MAX - 1, u64::MAX];
        for amount in amounts {
            for rate in [0, 1, 499, 500, 999, MAX_FEE] {
                let fee = fee_of(amount, rate);
                assert!(fee <= amount / 10, "{amount} at {rate}");
            }
        }
    }

    #[test]
    fn the_fields_of_a_bounty_do_not_overlap() {
        let keys = [MARKET, ID, POSTER, MINT, VAULT, JUDGE, ONLY, WORKER, WORK];
        let numbers = [
            AMOUNT, DEPOSIT, DEADLINE, WINDOW, OPENED, TAKEN, HANDED_IN, OBJECTED, CLOSED, PAID,
            FEE_PAID,
        ];
        let mut next = 8; // tag, version, state, bump, fee 4..6, and two bytes that are kept free
        for at in keys {
            assert_eq!(at, next);
            next += 32;
        }
        for at in numbers {
            assert_eq!(at, next);
            next += 8;
        }
        assert_eq!(next, 384);
        assert_eq!(LEN, next + 32);
        assert_eq!(MARKET_LEN, 112);
    }

    #[test]
    fn the_numbers_a_client_reads() {
        // src/bounty.ts tells a person what each of these means. They must not move.
        let all = [
            No::Terms,
            No::Judge,
            No::TokenAccount,
            No::WrongState,
            No::NotYours,
            No::TooLate,
            No::TooEarly,
            No::Work,
            No::WrongAccount,
            No::Fee,
            No::OtherTerms,
            No::Decimals,
            No::JudgeExpired,
        ];
        for (i, why) in all.into_iter().enumerate() {
            assert_eq!(why as u32, i as u32 + 1);
        }
        assert_eq!(
            [OPEN, TAKEN_BY, HANDED, DISPUTED, PAID_OUT, REFUNDED],
            [0, 1, 2, 3, 4, 5]
        );
    }

    #[test]
    fn reading_a_record() {
        let mut d = [0u8; LEN];
        d[AMOUNT..AMOUNT + 8].copy_from_slice(&u64::MAX.to_le_bytes());
        d[DEADLINE..DEADLINE + 8].copy_from_slice(&(-5i64).to_le_bytes());
        d[JUDGE..JUDGE + 32].copy_from_slice(&[7; 32]);
        assert_eq!(number(&d, AMOUNT), u64::MAX);
        assert_eq!(time(&d, DEADLINE), -5);
        assert_eq!(key(&d, JUDGE), [7; 32]);
        assert_eq!(key(&d, ONLY), ZERO);
    }
}
