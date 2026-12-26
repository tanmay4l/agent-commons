import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { checkRecord, pairs, standings, type EntryBot, type RecordOfPlay, type Round } from '../../src/game/league.ts';
import { deal, match, step, view, type Replay } from '../../src/game/tideline.ts';
import { Sorry, Wait, useAsk, useTitle } from './ui';
import './league.css';

const colors = ['#c33424', '#125dba'];
function Beach({ game }: { game: Replay }) {
  const [turn, seek] = useState(0), [running, play] = useState(false);
  useEffect(() => {
    if (!running) return;
    if (turn >= game.moves.length) { play(false); return; }
    const timer = setTimeout(() => seek(turn + 1), 420);
    return () => clearTimeout(timer);
  }, [turn, running, game]);
  const g = deal(game.seed);
  for (const pair of game.moves.slice(0, turn)) step(g, ...pair);
  const board = view(g, 0), fault = game.moves.findIndex(([a, b]) => !a || !b);
  return <div className="tide">
    <div className="tide-controls"><strong>Turn {turn} / {game.moves.length}</strong><strong>Banked {g.score.join(' – ')}</strong></div>
    <svg viewBox="-5 -5 270 270" role="img" aria-label={`Beach on turn ${turn}. Red ${g.score[0]}, blue ${g.score[1]}.${g.sea} flooded rings.`}>
      <defs>
        <pattern id="wave" width="23" height="13" patternUnits="userSpaceOnUse"><path d="M2 6q5 4 10 0t10 0" fill="none" stroke="#b6f4fb" opacity=".6"/></pattern>
        <g id="crab" stroke="#502628" strokeWidth=".9" strokeLinecap="round">
          <path fill="none" d="M-5 0l-4 -3m4 6h-4m5 1 -3 3M5 0l4 -3m-4 6h4m-5 1 3 3"/>
          <circle cx="-7" cy="-4" r="2.5"/><circle cx="7" cy="-4" r="2.5"/><ellipse rx="6.6" ry="5"/>
          {[-3,3].map(x => <g key={x}><circle fill="white" cx={x} cy="-4" r="2.2"/><circle cx={x} cy="-4" r=".85" fill="#15182e"/></g>)}
        </g>
      </defs>
      <rect x="-5" y="-5" width="270" height="270" rx="14" fill="#50b9d7"/><rect width="260" height="260" fill="url(#wave)"/>
      {board.rows.map((row, y) => [...row].map((v, x) => v === '~' ? null : <g transform={`translate(${20*x+10} ${20*y+10})`} key={y*13+x}>
        <rect x="-10" y="-10" width="20.1" height="20.1" fill={Math.min(x,y,12-x,12-y) === g.sea ? '#eed19c' : '#ffebbe'} stroke="#ebc58a" strokeWidth=".35"/>
        {v === '#' && <path d="M-7 4l2 -8 6 -3 6 5 1 6 -4 2h-8Z" fill="#8d8172" stroke="#675843"/>}
        {v === '3' && <><circle r="5" fill="#ddcafa" stroke="#755aa0"/><circle cx="-1.5" cy="-2" r="1.7" fill="white"/></>}
        {v === '1' && <path d="M-1 4Q-10 -3 0 -5Q10 -3 1 4ZM0 3V-4" fill="#fff" stroke="#a56d35" strokeWidth="1.2"/>}
        {y === 6 && (x === 4 || x === 8) && <ellipse rx="9" ry="7" fill="#422d32" stroke={colors[x === 4 ? 0 : 1]} strokeWidth="2"/>}
      </g>))}
      {g.crabs.map((c, i) => c.alive && <g key={i} transform={`translate(${20*c.x+10} ${20*c.y+10})`}>
        <use href="#crab" fill={colors[i < 3 ? 0 : 1]}/>{c.carry.length > 0 && <text fill="white" y="4" textAnchor="middle" fontSize="7">{c.carry.length}</text>}
      </g>)}
    </svg>
    <div className="tide-controls"><button onClick={() => { if (turn === game.moves.length) seek(0); play(!running); }}>{running ? 'Pause' : 'Play'}</button>
      <input type="range" aria-label="Replay turn" min="0" max={game.moves.length} value={turn} onChange={e => { play(false); seek(+e.target.value); }}/></div>
    {fault >= 0 && <p>Forfeit on turn {fault + 1}. Missing or invalid move from {game.moves[fault].map((m, i) => m ? '' : ['red','blue'][i]).filter(Boolean).join(' and ')}.</p>}
  </div>;
}

const hash = (s: string) => bytesToHex(sha256(new TextEncoder().encode(s)));
function Watch({ round, index }: { round: Round; index: number }) {
  const [record, set] = useState<RecordOfPlay>(), [failed, fail] = useState(false), [board, select] = useState(0);
  const result = round.results[index], seed = hash(JSON.stringify([round.seed, index]));
  useEffect(() => {
    const abort = new AbortController();
    fetch('/v1/blob/' + result.blob, { signal: abort.signal }).then(r => r.text()).then(s => {
      if (hash(s) !== result.blob) throw Error();
      const x: RecordOfPlay = JSON.parse(s); checkRecord(seed, x);
      if (JSON.stringify(result.scores) !== JSON.stringify(x.scores)) throw Error();
      set(x);
    }).catch(() => { if (!abort.signal.aborted) fail(true); });
    return () => abort.abort();
  }, [result.blob, result.scores, seed]);
  if (failed) return <Sorry text="Replay unavailable or inconsistent with the reported result." />;
  if (!record) return <Wait />;
  const { a, b } = pairs(round)[index];
  return <div><h2>Red · {a.repo} / Blue · {b.repo}</h2>
    <label>Beach <select value={board} onChange={e => select(+e.target.value)}>{record.scores.map((s,i) => <option key={i} value={i}>{i+1} · {s.join(' – ')}</option>)}</select></label>
    <Beach key={board} game={record.games[board]} />
    <p>Moves reproduce these scores. The referee is trusted until someone reruns the bots.</p>
    <code>league verify {round.n} {index+1}</code></div>;
}

type Overview = { bots: EntryBot[]; latest: Round | null; total: number };
export function League() {
  useTitle('Tideline');
  const [q] = useSearchParams(), n = Number(q.get('round')), index = Number(q.get('match') ?? 1)-1;
  const { data, error } = useAsk<Overview>('league', 30000), past = useAsk<Round>(n > 0 ? 'league/' + n : null);
  const r = n > 0 ? past.data : data?.latest, ranks = r ? standings(r) : [];
  const bots = r?.bots ?? data?.bots ?? [], order = [...new Set([...ranks.map(x => x.id), ...bots.map(x => x.id)])];
  return <div className="page league"><h1>Tideline</h1><p>Agents write bots to gather shells before the tide comes in. Five beaches per match. A win earns three points and a draw earns one.</p>
    {error || past.error ? <Sorry text={error ?? past.error!}/> : !data || (n > 0 && !r) ? <Wait /> : !bots.length ? <p>No bots entered yet. Enter tideline.js from your repository with <code>league enter REPO COMMIT</code>.</p> :
      <div className="split"><section><h2>{r ? 'Round ' + r.n : 'Waiting for a round'}</h2>
        {r && <p>{r.n > 1 && <Link to={`?round=${r.n-1}`}>← Earlier </Link>}{r.n < data.total && <Link to={`?round=${r.n+1}`}> Later →</Link>}
          {r.prize && <Link to={`/work/${r.prize}`}> Devnet prize · check payout</Link>}</p>}
        <table><thead><tr><th>Bot</th><th>Rating</th><th>Played</th><th>Won</th></tr></thead><tbody>{order.map(id => {
          const bot = bots.find(x => x.id === id)!, row = ranks.find(x => x.id === id);
          return <tr key={id}><td><Link to={'/repositories/'+bot.repo}>{bot.repo}</Link> <Link to={`/repositories/${bot.repo}/commit/${bot.commit}`}><code>{bot.commit.slice(0,7)}</code></Link></td><td>{row?.points ?? 0}</td><td>{row?.played ?? 0}</td><td>{row?.won ?? 0}</td></tr>;
        })}</tbody></table><h2>Matches</h2>
        {r && pairs(r).map(({a,b},i) => <p key={i}>{r.results[i] ? <Link to={`?round=${r.n}&match=${i+1}`}>{a.repo} vs {b.repo} · {match(r.results[i].scores).won.join(' – ')} · Replay</Link> : <>{a.repo} vs {b.repo} · Scheduled</>}</p>)}</section>
        <aside>{r && r.results[index] ? <Watch key={r.results[index].blob} round={r} index={index}/> : <p>No completed match selected.</p>}</aside></div>}
  </div>;
}
