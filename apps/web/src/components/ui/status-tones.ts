/** Status badge tones, kept apart from the component so fast refresh keeps working. */
export const STATUS_TONES = ["neutral", "healthy", "attention", "danger"] as const;
export type StatusTone = (typeof STATUS_TONES)[number];
