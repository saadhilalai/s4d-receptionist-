export interface OutgoingSms {
  from: string;
  to: string;
  body: string;
  statusCallbackUrl?: string;
  /** The client's own Twilio Messaging Service (A2P 10DLC registered), if set in their config. */
  messagingServiceSid?: string;
}

export interface SmsSendResult {
  /** Twilio's message id (SM...), or a LOG- id when only logged. */
  sid: string | null;
  /** queued | sent | logged */
  status: string;
}

/** Low-level texting. Never call this directly: go through services/messenger.ts. */
export interface SmsGateway {
  readonly live: boolean;
  send(msg: OutgoingSms): Promise<SmsSendResult>;
}

export class SmsSendError extends Error {
  constructor(
    message: string,
    /** Twilio error code, e.g. 21610 = recipient replied STOP. */
    readonly code: number | null,
  ) {
    super(message);
  }
}
