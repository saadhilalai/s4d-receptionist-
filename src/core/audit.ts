/**
 * After every call we check what the ASSISTANT said. If it looks like it quoted a price or made a
 * promise it shouldn't have, the owner's summary gets a "please review" warning.
 * This is a safety net on top of the prompt rules, not a replacement for them.
 */
import type { TranscriptTurn } from '../store/types';

const CHECKS: Array<{ flag: string; pattern: RegExp }> = [
  {
    flag: 'The assistant may have mentioned a price. Please check the transcript.',
    pattern: /(\$\s?\d)|\b\d+\s?(dollars|bucks)\b|\b(costs?|price is|runs about|usually around|ballpark)\b[^.]*\d/i,
  },
  {
    flag: 'The assistant may have promised a time or booking. Please check the transcript.',
    pattern:
      /\b(you('| a)re (all )?(booked|confirmed|scheduled)|i('ve| have) (booked|scheduled|confirmed) (you|your|it|the)|we('ll| will) be there (at|by|in|today|tomorrow)|a technician will (be there|arrive) (at|by|in|today|tomorrow)|guarantee)\b/i,
  },
];

export function auditTranscript(turns: TranscriptTurn[]): string[] {
  const said = turns.filter((t) => t.role === 'assistant').map((t) => t.text);
  const flags: string[] = [];
  for (const c of CHECKS) if (said.some((s) => c.pattern.test(s))) flags.push(c.flag);
  return flags;
}

/** Number of words the caller actually said (used to tell a real call from a hang-up). */
export function callerWordCount(turns: TranscriptTurn[]): number {
  return turns
    .filter((t) => t.role === 'caller')
    .reduce((n, t) => n + t.text.split(/\s+/).filter(Boolean).length, 0);
}
