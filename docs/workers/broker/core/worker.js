// cl8-broker-core: no public address (workers_dev = false, no route, no preview URLs). Reached only by service binding.
// Each door binds to its own named entrypoint, so the door is fixed by the binding (set in the door's wrangler.toml,
// deployed by the conductor), never by anything a caller sends.
import { WorkerEntrypoint } from 'cloudflare:workers';
import { handle } from './logic.js';

const pick = (c) => ({ caller: c?.caller, action: c?.action, params: c?.params });

export class AgentDoor extends WorkerEntrypoint {
  async call(c) { return handle({ ...pick(c), door: 'agent' }, this.env); }
}
export class PeopleDoor extends WorkerEntrypoint {
  async call(c) { return handle({ ...pick(c), door: 'people' }, this.env); }
}
export default {
  async fetch() { return new Response('not found', { status: 404 }); },
};
