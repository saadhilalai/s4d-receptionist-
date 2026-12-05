/**
 * The list of clients. `npm run client:new` adds new clients here automatically.
 * Each client lives in its own file next to this one.
 */
import type { ClientConfig } from '../config/types';
import demoHeatingAir from './demo-heating-air';

export const ALL_CLIENTS: ClientConfig[] = [
  demoHeatingAir,
  // new clients are added above this line
];
