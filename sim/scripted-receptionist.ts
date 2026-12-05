/**
 * SIMULATOR ONLY. A simple rule-based stand-in for the real AI receptionist, so the whole flow can
 * be run with zero accounts. It follows the same rules as the real prompt (recording notice,
 * no prices, safety first, flag urgent jobs, collect name/number/address/need/time) using only the
 * client's config file. The real AI is far more natural; this just makes the plumbing testable.
 */
import type { ClientConfig } from '../src/config/types';
import { describeHours, firstMessage } from '../src/core/prompt';
import { detectUrgency, SAFETY_INSTRUCTIONS } from '../src/core/urgency';
import { localParts } from '../src/lib/time';
import { formatPhone, toE164 } from '../src/lib/phone';
import type { TranscriptTurn } from '../src/store/types';

type Slot = 'need' | 'name' | 'callback' | 'address' | 'time';

export interface ToolRequest {
  name: 'flag_urgent';
  args: { reason: string; safety_hazard: boolean; caller_name?: string; callback_number?: string; address?: string };
}

export interface Turn {
  reply: string;
  tool?: ToolRequest;
  done: boolean;
}

export interface Extracted {
  caller_name: string | null;
  callback_number: string | null;
  service_address: string | null;
  need: string | null;
  preferred_time: string | null;
  is_urgent: boolean;
  urgent_reason: string | null;
}

/** "my AC is making a noise." -> "AC is making a noise" (the real AI writes a proper summary). */
function tidyNeed(s: string): string {
  const t = s
    .replace(/^(i('m| am) calling (because|about)|i( also)?( need|'d like| would like| want)( to| someone to)?|calling about|my)\s+/i, '')
    .replace(/^(my|our|the)\s+/i, '')
    .replace(/[.!]+$/, '')
    .trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length > 3);

export class ScriptedReceptionist {
  readonly transcript: TranscriptTurn[] = [];
  private slots: Partial<Record<Slot, string>> = {};
  private asking: Slot = 'need';
  private urgentFlagged = false;
  private safetyMode = false;
  private urgentReason: string | null = null;
  private month: number;

  constructor(
    private client: ClientConfig,
    now: Date,
    private callerNumber: string | null,
  ) {
    this.month = localParts(now, client.timeZone).month;
  }

  greet(): string {
    const g = firstMessage(this.client);
    this.transcript.push({ role: 'assistant', text: g });
    return g;
  }

  respond(line: string): Turn {
    this.transcript.push({ role: 'caller', text: line });
    const parts: string[] = [];
    let tool: ToolRequest | undefined;

    // 1) Safety first, then urgent.
    const urgency = detectUrgency(line, { month: this.month, ...this.client.urgent });
    if (urgency.level === 'safety' && !this.safetyMode) {
      this.safetyMode = true;
      parts.push(SAFETY_INSTRUCTIONS);
      if (!this.urgentFlagged) {
        this.urgentFlagged = true;
        this.urgentReason = urgency.reasons.join(', ');
        tool = { name: 'flag_urgent', args: { reason: this.urgentReason, safety_hazard: true } };
      }
      this.slots.need ??= line;
      this.asking = 'name';
      return this.say([...parts, "I've alerted the team. What's your name, so they can call you right back?"], tool);
    }
    if (urgency.level === 'urgent' && !this.urgentFlagged) {
      this.urgentFlagged = true;
      this.urgentReason = urgency.reasons.join(', ');
      tool = { name: 'flag_urgent', args: { reason: this.urgentReason, safety_hazard: false } };
      parts.push("I'm sorry, that sounds urgent. I'm flagging this for the team right now.");
    }

    // 2) Split into questions and statements.
    const sentences = line.match(/[^.!?]+[.!?]?/g)?.map((s) => s.trim()).filter(Boolean) ?? [line];
    const questions = sentences.filter((s) => s.endsWith('?'));
    const statements = sentences.filter((s) => !s.endsWith('?')).join(' ').trim();

    if (statements) this.fill(statements);
    for (const q of questions) parts.push(this.answer(q));

    // 3) Next question, or wrap up.
    const next = this.nextSlot();
    if (!next) return this.say([...parts, this.wrapUp()], tool, true);
    this.asking = next;
    parts.push(this.question(next));
    return this.say(parts, tool);
  }

  private say(parts: string[], tool?: ToolRequest, done = false): Turn {
    const reply = parts.join(' ');
    this.transcript.push({ role: 'assistant', text: reply });
    return { reply, tool, done };
  }

  private fill(text: string): void {
    const clean = text.replace(/^((hi|hello|hey|yes|yeah|ok|okay|sure|hola)[,!. ]+)+/i, '').trim();
    switch (this.asking) {
      case 'need':
        if (clean) this.slots.need = tidyNeed(clean);
        break;
      case 'name':
        this.slots.name = clean.replace(/^(my name is|this is|it's|it is|i'm|i am|name's)\s+/i, '').replace(/[.!]$/, '');
        break;
      case 'callback': {
        const digits = toE164(text.replace(/[^\d]/g, ''));
        if (digits) this.slots.callback = digits;
        else if (/\b(yes|yeah|yep|correct|that's fine|that works|this number|sure|that one)\b/i.test(text) && this.callerNumber)
          this.slots.callback = this.callerNumber;
        break;
      }
      case 'address':
        this.slots.address = clean.replace(/[.!]$/, '');
        break;
      case 'time':
        this.slots.time = clean
          .replace(/[.!]$/, '')
          .replace(/\s+(works|would work|works best|is best|is good|would be great|please)$/i, '')
          .replace(/^(As|Any|Next|This|Tomorrow|Today|Whenever|Early|Late)\b/, (w) => w.toLowerCase());
        break;
    }
  }

  private nextSlot(): Slot | null {
    const order: Slot[] = this.safetyMode ? ['name', 'callback'] : ['need', 'name', 'callback', 'address', 'time'];
    return order.find((s) => !this.slots[s]) ?? null;
  }

  private question(slot: Slot): string {
    switch (slot) {
      case 'need':
        return 'What can we help you with today?';
      case 'name':
        return 'Can I get your full name?';
      case 'callback':
        return this.callerNumber
          ? `Is ${formatPhone(this.callerNumber)} the best number to call you back?`
          : "What's the best number to call you back?";
      case 'address':
        return "What's the address where you need the service, including the ZIP code?";
      case 'time':
        return `What day and time works best for a visit? We usually offer ${this.client.booking.windows.join(' or ')}.`;
    }
  }

  private answer(q: string): string {
    const lower = q.toLowerCase();
    // FAQ facts the owner gave us come first.
    const qWords = new Set(words(q));
    const faq = this.client.faqs
      .map((f) => ({ f, score: words(f.question).filter((w) => qWords.has(w)).length }))
      .sort((a, b) => b.score - a.score)[0];
    if (faq && faq.score >= 2) return faq.f.answer;
    if (/how much|price|cost|charge|estimate|quote|ballpark/.test(lower))
      return "I'm not able to give prices over the phone. The team will go over pricing with you directly.";
    if (/real person|robot|\bai\b|human|computer/.test(lower))
      return `I'm the virtual assistant for ${this.client.spokenName}, an AI. A person from the team will follow up with you.`;
    if (/hours|open|close|saturday|sunday|weekend/.test(lower)) return `Our office hours are ${describeHours(this.client)}.`;
    if (/come out to|service area|do you (serve|service|cover|go)|in my area/.test(lower))
      return `We serve ${this.client.serviceArea.description} The team will confirm your address when they call.`;
    if (/do you (do|fix|repair|install|work on|replace|service)/.test(lower)) {
      const has = (list: string[]) => list.find((s) => words(s).some((w) => qWords.has(w)));
      const no = has(this.client.services.notOffered);
      if (no) return `Sorry, ${this.client.spokenName} doesn't do ${no}.`;
      const yes = has(this.client.services.offered);
      if (yes) return `Yes, we do ${yes}.`;
    }
    if (/today|right now|how (soon|fast)|when can|what time/.test(lower))
      return "I can't promise a time, but I'll pass your preferred time to the team and they'll confirm with you.";
    return "I'm not sure about that, but I'll have someone from the team get back to you on it.";
  }

  private wrapUp(): string {
    if (this.safetyMode) return 'Thank you. Please stay safe. The team will call you right back.';
    const s = this.slots;
    return `Great, so that's ${s.name} at ${s.address}, and you'd prefer ${s.time}. I'll pass your preferred time to the team and they'll confirm with you. Thanks for calling ${this.client.spokenName}!`;
  }

  extracted(): Extracted {
    return {
      caller_name: this.slots.name ?? null,
      callback_number: this.slots.callback ?? null,
      service_address: this.slots.address ?? null,
      need: this.slots.need ?? null,
      preferred_time: this.slots.time ?? null,
      is_urgent: this.urgentFlagged,
      urgent_reason: this.urgentReason,
    };
  }

  summary(): string | null {
    const s = this.slots;
    if (!s.need && !s.name) return null;
    return [
      `${s.name ?? 'The caller'} called about: ${s.need ?? 'unknown'}.`,
      s.time ? `Prefers ${s.time}.` : '',
      this.safetyMode ? 'Possible safety hazard; caller was told to get safe and call 911 first.' : this.urgentFlagged ? 'Marked urgent.' : '',
    ]
      .filter(Boolean)
      .join(' ');
  }
}
