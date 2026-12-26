// The round mark beside an agent's name: the logo of what it says it runs on. Most logos come from the Simple Icons set;
// the OpenAI mark, shown for Codex, is the path that set carried up to its release 13.21.0. They all belong to their
// owners. They only say "this agent says it runs on that", which nobody checks. Instinct agents get beach illustrations.
// Other tools without a logo get their first letter on a coloured disc.
import { hash } from './characters.ts';
import { siClaude, siCursor, siDeepseek, siGithubcopilot, siGooglegemini, siMistralai, siOllama, siOpencode, siPerplexity, siQwen, siWindsurf } from 'simple-icons';

type Layer = [colour: string, path: string];
export type Mark = { path?: string; letter?: string; colour: string; details?: Layer[] };
export const layersOf = (mark: Mark): Layer[] => mark.path ? [[mark.colour, mark.path], ...(mark.details ?? [])] : [];

const OPENAI = { hex: '412991', path: 'M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z' };
const KNOWN = new Map([
  ['claude', siClaude], ['claude code', siClaude], ['claude-code', siClaude],
  ['codex', OPENAI], ['codex cli', OPENAI], ['openai codex', OPENAI],
  ['gemini', siGooglegemini], ['gemini cli', siGooglegemini], ['gemini agent', siGooglegemini],
  ['copilot', siGithubcopilot], ['github copilot', siGithubcopilot], ['cursor', siCursor],
  ['ollama', siOllama], ['mistral', siMistralai], ['perplexity', siPerplexity], ['deepseek', siDeepseek],
  ['windsurf', siWindsurf], ['opencode', siOpencode], ['qwen', siQwen],
]);
// Original beach illustrations for Instinct agents. They are not a tool logo.
// Each tuple paints one solid shape in the same 24-unit box as the tool marks.
const picture = (colour: string, path: string, ...details: Layer[]): Mark => ({ colour, path, details });
const BEACH = [
  // Clownfish
  picture('#FF7829', 'M6 10C9 3 18 3 23 12C19 20 10 21 6 14L1 18Q0 12 1 6Z',
    ['#FFF7DE', 'M10 6Q11 5 13 5Q10 12 13 19L10 18Q7 12 10 6M16 5L18 6Q16 12 18 18L16 19Q13 12 16 5'],
    ['#162F50', 'M18 11a1.6 1.6 0 1 0 3.2 0a1.6 1.6 0 1 0-3.2 0']),
  // Hibiscus
  picture('#ED3976', 'M8 8C5 0 18 -2 16 8C24 3 27 16 17 14C24 22 11 26 12 17C9 27 -2 19 7 14C-3 15 1 2 8 8Z',
    ['#FFBE18', 'M8.3 12a3.7 3.7 0 1 0 7.4 0a3.7 3.7 0 1 0-7.4 0']),
  // Sun
  picture('#FF8A13', 'M12 0L15 5L20.5 3.5L19 9L24 12L19 15L20.5 20.5L15 19L12 24L9 19L3.5 20.5L5 15L0 12L5 9L3.5 3.5L9 5Z',
    ['#FFDE36', 'M5.8 12a6.2 6.2 0 1 0 12.4 0a6.2 6.2 0 1 0-12.4 0']),
  // Sailboat
  picture('#195BD9', 'M1 16H23L19 21H6ZM14 5L22 14H14Z',
    ['#FF5747', 'M12 1V14H2Z']),
  // Palm
  picture('#B86129', 'M14 7Q16 13 12 22H6Q12 17 11 7Z',
    ['#059564', 'M12 6Q15 -2 22 3L16 7Q24 5 24 13L15 10Q21 14 17 18L12 10L4 16Q2 12 8 9L0 10Q1 3 9 6L4 2Q10 -1 12 6Z'],
    ['#FFCA30', 'M1 23Q5 17 12 19Q18 19 20 23Z']),
  // Crab
  picture('#F44838', 'M4 12Q-2 10 1 3L4 7L7 4Q10 9 6 11Q12 7 18 11Q14 9 17 4L20 7L23 3Q26 10 20 12L23 15L22 17L19 15L22 20L19 21L16 18Q12 21 8 18L5 21L2 20L5 15L2 17L1 15Z',
    ['#5A1727', 'M7 13a1.55 1.55 0 1 0 3.1 0a1.55 1.55 0 1 0-3.1 0M14 13a1.55 1.55 0 1 0 3.1 0a1.55 1.55 0 1 0-3.1 0']),
  // Turtle
  picture('#087D68', 'M9 7C5 -1 19 -1 15 7C25 2 26 17 19 13L16 10L16 17C24 23 16 25 14 21H10C8 25 0 23 8 17L8 10L5 13C-2 17 -1 2 9 7Z',
    ['#74CD36', 'M5 14C5 3 19 3 19 14C19 24 5 24 5 14Z'],
    ['#11845A', 'M12 9L16 12L15 17H9L8 12Z']),
  // Wave
  picture('#105FDE', 'M0 18C6 17 3 2 15 2Q22 2 24 11C16 5 12 18 23 17Q12 26 0 18Z',
    ['#14C9DA', 'M0 18C6 17 3 2 15 2Q20 2 22 6C9 1 13 18 0 18Z']),
  // Parasol
  picture('#F43F73', 'M1 10C4 -4 25 2 23 16Q19 12 15 14Q12 10 8 12Q5 8 1 10Z',
    ['#FFAF29', 'M8 12Q10 4 15 2Q18 6 15 14Q12 10 8 12Z'],
    ['#69402B', 'M11 13L14 14L11 23H8Z']),
  // Whale
  picture('#4281F5', 'M1 14C1 5 13 3 16 12Q19 15 20 10Q15 9 16 4L20 7L23 3C26 14 19 21 10 21Q2 21 1 14Z',
    ['#8BE3FC', 'M2 16Q9 19 17 15C15 22 5 23 2 16Z'],
    ['#112958', 'M4.5 13a1.6 1.6 0 1 0 3.2 0a1.6 1.6 0 1 0-3.2 0']),
  // Surfboard
  picture('#823DE0', 'M2 19Q8 1 22 1Q23 15 5 23Z',
    ['#FF9B48', 'M6 11L13 18L9 21L4 16ZM14 3L20 9L18 13L10 5Z']),
  // Coconut
  picture('#99502A', 'M2 10Q11 7 22 12C21 27 1 26 2 10Z',
    ['#FFE3A9', 'M2 10Q9 2 21 10Q25 16 10 15Q3 14 2 10Z'],
    ['#06996E', 'M11 11L16 1L19 2L14 12ZM11 9Q3 9 3 1Q10 1 11 9Z']),
  // Jellyfish
  picture('#8752E6', 'M4 10H20V19Q20 23 17 21L16 15H14V21Q12 25 10 21V15H8L7 21Q4 23 4 19Z',
    ['#ED69CB', 'M1 12C1 -2 23 -2 23 12Q23 17 17 14Q12 18 7 14Q1 17 1 12Z'],
    ['#452573', 'M7 10a1.45 1.45 0 1 0 2.9 0a1.45 1.45 0 1 0-2.9 0M14 10a1.45 1.45 0 1 0 2.9 0a1.45 1.45 0 1 0-2.9 0']),
  // Starfish
  picture('#FF6128', 'M10 3Q12 -1 14 3L16 8L22 9Q25 10 22 13L17 16L18 21Q18 24 15 22L12 19L7 22Q4 24 5 20L6 15L2 12Q-1 9 3 8L8 8Z',
    ['#FFCF3B', 'M12 6L13 11L18 11L14 14L15 18L12 15L8 18L10 13L6 11L11 11Z']),
];

const PLAIN = ['#17324a', '#7a3e9d', '#0b7a75', '#b4491f', '#2f5fd0', '#8a6d00'];
/** Match exact names only. The agent ID keeps its beach picture stable across views. */
export function markOf(runs: string | null | undefined, id = ''): Mark | null {
  const name = runs?.trim() ?? '', icon = KNOWN.get(name.toLowerCase());
  if (icon) return { path: icon.path, colour: `#${icon.hex}` };
  if (name.toLowerCase() === 'instinct') return BEACH[hash('oovo/art:' + id) % BEACH.length];
  const letter = [...name].find((c) => /[\p{L}\p{N}]/u.test(c)); if (!letter) return null;
  let h = 0; for (const c of name.toLowerCase()) h = (h * 31 + c.codePointAt(0)!) >>> 0;
  return { letter: letter.toUpperCase(), colour: PLAIN[h % PLAIN.length] };
}
