import type { GenerationKind } from '../../shared/types.ts';
import type { ChatMessage } from '../adapters/types.ts';

export const MAX_ENHANCED_PROMPT_CHARS = 8000;

const SYSTEM_RULES = [
  'Rewrite the prompt once into one production-ready prompt.',
  'Return only the rewritten prompt: no commentary, no markdown, no code fences, and no labels or quotation marks.',
  'Write in the same language as the input prompt.',
  'Preserve the subject and intent of the original prompt.',
  'Do not invent brand names, product names, or celebrity names.',
].join(' ');

/**
 * Build the two-message chat request for prompt enhancement.
 *
 * The image and video system instructions deliberately stay distinct (and the
 * image instruction never mentions "video") so adapters can infer the medium
 * from the system message when needed.
 */
export function buildEnhanceMessages(prompt: string, kind: GenerationKind): ChatMessage[] {
  const focus =
    kind === 'video'
      ? 'You enhance prompts for video generation. Describe subject motion, camera movement, pacing, and lighting in the rewritten prompt.'
      : 'You enhance prompts for still image generation. Describe composition, lighting, lens, and style in the rewritten prompt.';
  return [
    { role: 'system', content: `${focus} ${SYSTEM_RULES}` },
    { role: 'user', content: prompt },
  ];
}

function stripOneWrappingFence(text: string): string {
  if (text.length < 6 || !text.startsWith('```') || !text.endsWith('```')) {
    return text;
  }
  const body = text.slice(3, -3);
  const newline = body.indexOf('\n');
  if (newline < 0) {
    // Single-line fence: ```prompt```
    return body;
  }
  // The first line of a fenced block is an optional info/language tag; drop
  // it whole. Everything after that newline is the content, untouched.
  return body.slice(newline + 1);
}

/**
 * Normalize model output for the enhance API: trim, unwrap at most one
 * triple-backtick fence (with an optional language tag line), trim again,
 * preserve internal whitespace, and cap at 8000 characters.
 */
export function cleanEnhancedPrompt(raw: string): { prompt: string; truncated: boolean } {
  const input = typeof raw === 'string' ? raw : '';
  let text = stripOneWrappingFence(input.trim()).trim();
  let truncated = false;
  if (text.length > MAX_ENHANCED_PROMPT_CHARS) {
    text = text.slice(0, MAX_ENHANCED_PROMPT_CHARS);
    truncated = true;
  }
  return { prompt: text, truncated };
}
