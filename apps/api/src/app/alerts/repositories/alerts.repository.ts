import type {
  AlertChannel,
  AlertEvent,
  AlertRule,
  FiringState,
} from '../domain/alerts';

/** DI token for AlertsRepository. */
export const ALERTS_REPOSITORY = Symbol('ALERTS_REPOSITORY');

/** Where rules, channels, alert states and sent alerts live. */
export interface AlertsRepository {
  listRules(): AlertRule[];
  findRule(id: string): AlertRule | undefined;
  /** Inserts or replaces by id. */
  saveRule(rule: AlertRule): void;
  /** Deletes the rule and its alert states. */
  deleteRule(id: string): boolean;

  listChannels(): AlertChannel[];
  findChannel(id: string): AlertChannel | undefined;
  saveChannel(channel: AlertChannel): void;
  deleteChannel(id: string): boolean;

  listStates(): FiringState[];
  addState(state: FiringState): void;
  removeState(ruleId: string, subject: string): void;
  /** Forgets every alert of one rule (it was disabled or changed). */
  clearStates(ruleId: string): void;

  /** Adds an event and trims the oldest past the limit. */
  addEvent(event: Omit<AlertEvent, 'id'>, keep: number): void;
  /** Newest first. */
  listEvents(limit: number): AlertEvent[];
}
