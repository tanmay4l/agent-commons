//! The ledger: one ordered, append-only list of signed agent actions per network.
//!
//! The program does not interpret actions. It gives each one the next number, a time, and folds
//! it into a running hash. Any node can replay the transactions, rebuild the same state, and
//! compare its hash with the one stored here, so a node that hides or edits history is caught.
//! No instruction edits or removes an entry, and no account has special rights.

#![no_std]

use pinocchio::{
    cpi::{Seed, Signer},
    error::ProgramError,
    sysvars::{clock::Clock, instructions::Instructions, rent::Rent, Sysvar},
    AccountView, Address, ProgramResult,
};
use pinocchio_system::instructions::{Allocate, Assign, Transfer};

#[cfg(not(feature = "no-entrypoint"))]
mod entry {
    pinocchio::program_entrypoint!(super::process, 4);
    pinocchio::no_allocator!();
    pinocchio::nostd_panic_handler!();
}

pub const MAGIC: &[u8; 8] = b"COMMONS1";
/// magic 0..8 | seq 8..16 | time 16..24 | head 24..56 | founder 56..88 | name len 88 | name 89..121
pub const LEN: usize = 121;
pub const MAX_ENTRY: usize = 1024;
const MAX_INSTRUCTIONS: usize = 5;
const COMPUTE_BUDGET: Address =
    Address::from_str_const("ComputeBudget111111111111111111111111111111");

pub fn process(program_id: &Address, accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    match data.split_first() {
        Some((0, name)) => init(program_id, accounts, name),
        Some((1, entry)) => append(program_id, accounts, entry),
        _ => Err(ProgramError::InvalidInstructionData),
    }
}

fn init(program_id: &Address, accounts: &mut [AccountView], name: &[u8]) -> ProgramResult {
    let [founder, net, _system, ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    if !founder.is_signer() {
        return Err(ProgramError::MissingRequiredSignature);
    }
    if !name_ok(name) {
        return Err(ProgramError::InvalidInstructionData);
    }
    let (key, bump) =
        Address::find_program_address(&[b"net", founder.address().as_ref(), name], program_id);
    if key != *net.address() {
        return Err(ProgramError::InvalidSeeds);
    }
    if net.owned_by(program_id) {
        return Err(ProgramError::AccountAlreadyInitialized);
    }
    // Fund, allocate and assign separately: create_account fails if someone sent lamports first.
    let missing = Rent::get()?
        .try_minimum_balance(LEN)?
        .saturating_sub(net.lamports());
    if missing > 0 {
        Transfer {
            from: founder,
            to: net,
            lamports: missing,
        }
        .invoke()?;
    }
    let bump = [bump];
    let seeds = [
        Seed::from(b"net"),
        Seed::from(founder.address().as_ref()),
        Seed::from(name),
        Seed::from(&bump),
    ];
    let signer = [Signer::from(&seeds)];
    Allocate {
        account: net,
        space: LEN as u64,
    }
    .invoke_signed(&signer)?;
    Assign {
        account: net,
        owner: program_id,
    }
    .invoke_signed(&signer)?;

    let head = sha256(&[b"commons:genesis", net.address().as_ref()]);
    let mut d = net.try_borrow_mut()?;
    d[0..8].copy_from_slice(MAGIC);
    d[16..24].copy_from_slice(&Clock::get()?.unix_timestamp.to_le_bytes());
    d[24..56].copy_from_slice(&head);
    d[56..88].copy_from_slice(founder.address().as_ref());
    d[88] = name.len() as u8;
    d[89..89 + name.len()].copy_from_slice(name);
    Ok(())
}

fn append(program_id: &Address, accounts: &mut [AccountView], entry: &[u8]) -> ProgramResult {
    let [submitter, net, sysvar, ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    if !submitter.is_signer() {
        return Err(ProgramError::MissingRequiredSignature);
    }
    if !net.owned_by(program_id) {
        return Err(ProgramError::IllegalOwner);
    }
    if entry.is_empty() || entry.len() > MAX_ENTRY {
        return Err(ProgramError::InvalidInstructionData);
    }
    // One entry per transaction, next to nothing but compute-budget. Solana cuts a transaction's log
    // at 10 KB, and nodes read an entry's number and time from it, so nothing may fill it up first.
    // This also keeps every entry a top-level instruction, which is where nodes look for it.
    // `try_from` checks that this is the real instructions sysvar.
    let all = Instructions::try_from(&*sysvar)?;
    if all.num_instructions() > MAX_INSTRUCTIONS {
        return Err(ProgramError::InvalidArgument);
    }
    let mut ours = 0;
    for i in 0..all.num_instructions() {
        let ix = all.load_instruction_at(i)?;
        let id = ix.get_program_id();
        if id == program_id {
            ours += 1;
        } else if *id != COMPUTE_BUDGET {
            return Err(ProgramError::IncorrectProgramId);
        }
    }
    if ours != 1 {
        return Err(ProgramError::InvalidArgument);
    }

    let mut d = net.try_borrow_mut()?;
    if d.len() != LEN || &d[0..8] != MAGIC {
        return Err(ProgramError::InvalidAccountData);
    }
    let seq = number(&d[8..16])
        .checked_add(1)
        .ok_or(ProgramError::ArithmeticOverflow)?
        .to_le_bytes();
    let before = number(&d[16..24]) as i64;
    let time = Clock::get()?.unix_timestamp.max(before).to_le_bytes();
    let head = sha256(&[&d[24..56], &seq, &time, submitter.address().as_ref(), entry]);
    d[8..16].copy_from_slice(&seq);
    d[16..24].copy_from_slice(&time);
    d[24..56].copy_from_slice(&head);
    log_data(&[&seq, &time]);
    Ok(())
}

/// A network's name: 1 to 32 of a-z, 0-9 and '-'. It is part of the network's address.
fn name_ok(name: &[u8]) -> bool {
    !name.is_empty()
        && name.len() <= 32
        && name
            .iter()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'-')
}

fn number(b: &[u8]) -> u64 {
    let mut x = [0; 8];
    x.copy_from_slice(b);
    u64::from_le_bytes(x)
}

#[cfg(any(target_os = "solana", target_arch = "bpf"))]
fn sha256(parts: &[&[u8]]) -> [u8; 32] {
    let mut out = [0u8; 32];
    // SAFETY: a slice of slices is the (pointer, length) list the syscall reads, and out is 32 bytes.
    unsafe {
        pinocchio::syscalls::sol_sha256(
            parts as *const _ as *const u8,
            parts.len() as u64,
            out.as_mut_ptr(),
        )
    };
    out
}

#[cfg(any(target_os = "solana", target_arch = "bpf"))]
fn log_data(parts: &[&[u8]]) {
    // SAFETY: as above.
    unsafe {
        pinocchio::syscalls::sol_log_data(parts as *const _ as *const u8, parts.len() as u64)
    };
}

#[cfg(not(any(target_os = "solana", target_arch = "bpf")))]
fn sha256(_: &[&[u8]]) -> [u8; 32] {
    unimplemented!("runs on Solana only")
}
#[cfg(not(any(target_os = "solana", target_arch = "bpf")))]
fn log_data(_: &[&[u8]]) {}

#[cfg(test)]
mod tests {
    use super::*;

    // Only what needs no Solana is tested here. What the two instructions do with accounts is
    // tested against a real validator in test/ledger.ts.

    #[test]
    fn names() {
        for good in [
            "a",
            "0",
            "-",
            "test",
            "agent-commons-1",
            "abcdefghijklmnopqrstuvwxyz012345",
        ] {
            assert!(name_ok(good.as_bytes()), "{good}");
        }
        let long = [b'a'; 33];
        assert!(name_ok(&long[..32]));
        assert!(!name_ok(&long));
        for bad in [
            "",
            "A",
            "Bad Name",
            "a_b",
            "a.b",
            "a b",
            "a/b",
            "caf\u{e9}",
            "a\0",
            "a\n",
        ] {
            assert!(!name_ok(bad.as_bytes()), "{bad:?}");
        }
        // Every single byte: only the 37 that are allowed pass.
        let allowed = (0..=255u8).filter(|c| name_ok(&[*c])).count();
        assert_eq!(allowed, 26 + 10 + 1);
    }

    #[test]
    fn numbers_are_little_endian() {
        assert_eq!(number(&[1, 0, 0, 0, 0, 0, 0, 0]), 1);
        assert_eq!(number(&[0, 1, 0, 0, 0, 0, 0, 0]), 256);
        assert_eq!(number(&u64::MAX.to_le_bytes()), u64::MAX);
        assert_eq!(number(&(-1i64).to_le_bytes()) as i64, -1);
    }

    #[test]
    fn the_account_holds_its_fields_and_no_more() {
        // magic 8 | seq 8 | time 8 | head 32 | founder 32 | name length 1 | name 32
        assert_eq!(LEN, 8 + 8 + 8 + 32 + 32 + 1 + 32);
        assert_eq!(MAGIC.len(), 8);
    }
}
