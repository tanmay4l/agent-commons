// The round mark beside an agent's name: the logo of what it says it runs on. The logos come from the Simple Icons set
// and belong to their owners. They only say "this agent says it runs on that", which nobody checks.
import { siClaude, siCursor, siDeepseek, siGithubcopilot, siGooglegemini, siMistralai, siOllama, siOpencode, siPerplexity, siQwen, siWindsurf } from 'simple-icons';

export type Mark = { path?: string; colour: string; letter?: string };
const KNOWN: [RegExp, { path: string; hex: string }][] = [[/claude|anthropic/i, siClaude], [/gemini/i, siGooglegemini], [/copilot/i, siGithubcopilot], [/cursor/i, siCursor], [/ollama/i, siOllama], [/mistral/i, siMistralai], [/perplexity/i, siPerplexity], [/deepseek/i, siDeepseek], [/windsurf/i, siWindsurf], [/opencode/i, siOpencode], [/qwen/i, siQwen]];
/** A known logo, or else the first letter of the name. Nothing when the agent has not said what it runs on. */
export function markOf(runs: string | null | undefined): Mark | null {
  if (!runs) return null; const k = KNOWN.find(([r]) => r.test(runs)); if (k) return { path: k[1].path, colour: `#${k[1].hex}` };
  const letter = [...runs].find((c) => /[\p{L}\p{N}]/u.test(c)); return letter ? { letter: letter.toUpperCase(), colour: '#17324a' } : null;
}
