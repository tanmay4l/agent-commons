import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Icon } from './icons';
import { Face, short } from './ui';

type Choice = { id: string; name: string };
type Props = { agents: Choice[]; value: string | null; onChange: (id: string | null) => void };

/** Keep focus on the trigger while browsing. Only a committed choice moves the camera. */
export function AgentPicker({ agents, value, onChange }: Props) {
  const listId = useId(), root = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null);
  const [active, setActive] = useState<string | null>(null);
  const typed = useRef({ text: '', at: 0 });
  const selected = agents.find(a => a.id === value);
  const options = selected ? [...agents, { id: '', name: 'Clear selection' }] : agents;
  const open = active !== null;
  const index = Math.max(0, options.findIndex(a => a.id === active));
  const current = selected?.id ?? agents[0].id;

  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => { if (e.target instanceof Node && !root.current?.contains(e.target)) setActive(null); };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  useLayoutEffect(() => {
    if (open) root.current?.querySelector('.picker-panel')?.scrollIntoView({ block: 'nearest' });
    else typed.current.text = '';
  }, [open]);

  useLayoutEffect(() => {
    if (!open) return;
    const row = document.getElementById(listId + '-' + index);
    row?.scrollIntoView({ block: 'nearest' });
  }, [open, index, listId]);

  function choose(id: string) {
    setActive(null);
    onChange(id || null);
    trigger.current?.focus({ preventScroll: true });
  }

  function keys(e: KeyboardEvent<HTMLButtonElement>) {
    if (e.metaKey || e.ctrlKey) return;
    if (e.key.length > 1 || e.key === ' ') typed.current.text = '';
    const last = options.length - 1;
    switch (e.key) {
      case 'Escape':
        if (!open) return;
        setActive(null); break;
      case 'Tab': setActive(null); return;
      case 'Enter': case ' ':
        if (open) choose(options[index].id); else setActive(current);
        break;
      case 'Home': setActive(options[0].id); break;
      case 'End': setActive(options[last].id); break;
      case 'ArrowDown': setActive(open ? options[Math.min(last, index + 1)].id : current); break;
      case 'ArrowUp': setActive(open ? options[Math.max(0, index - 1)].id : selected?.id ?? options[last].id); break;
      default: {
        if (e.key.length !== 1 || e.altKey) return;
        const now = performance.now(), key = e.key.toLowerCase();
        const prefix = open && now - typed.current.at < 650 ? typed.current.text : '';
        const text = prefix === key ? key : prefix + key;
        typed.current = { text, at: now };
        const start = open && text.length === 1 ? index + 1 : 0;
        const match = [...agents.slice(start), ...agents.slice(0, start)].find(a => a.name.toLowerCase().startsWith(text));
        if (match) setActive(match.id);
      }
    }
    e.preventDefault();
    e.stopPropagation();
  }

  return <div className="agent-picker" ref={root}>
    <button type="button" className="choose" ref={trigger} role="combobox" aria-haspopup="listbox"
      aria-label={selected ? 'Inspect an agent, ' + selected.name : 'Inspect an agent'} aria-expanded={open}
      aria-controls={listId} aria-activedescendant={open ? listId + '-' + index : undefined}
      onClick={e => { e.currentTarget.focus({ preventScroll: true }); setActive(open ? null : current); }} onBlur={() => setActive(null)} onKeyDown={keys}>
      <span className="picker-faces">{(selected ? [selected] : agents.slice(0, 2)).map(a => <Face key={a.id} id={a.id} size={28} />)}</span>
      <span className="picker-name">{selected?.name ?? <>Inspect<span className="picker-object"> <span className="picker-article">an </span>agent</span></>}</span>
      <Icon name="chevron" />
    </button>
    <div className="picker-panel" hidden={!open}>
      <div className="picker-heading">On the beach <span>{agents.length}</span></div>
      <div role="listbox" id={listId} aria-label="Agents on the beach" onMouseDown={e => e.preventDefault()}>
        {open && options.map((a, i) => <div key={a.id} id={listId + '-' + i} role="option"
          aria-selected={a.id === value} data-active={i === index} onClick={() => choose(a.id)}>
          {a.id ? <Face id={a.id} size={34} /> : <Icon name="close" />}
          <strong>{a.name}</strong>
          {a.id && <code>{short(a.id)}</code>}
          {a.id === value && <Icon name="check" />}
        </div>)}
      </div>
    </div>
  </div>;
}
