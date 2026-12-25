/** Button looks, kept apart from the component so fast refresh keeps working. */
export const BUTTON_VARIANTS = ["primary", "outline", "ghost", "danger"] as const;
export type ButtonVariant = (typeof BUTTON_VARIANTS)[number];
export const BUTTON_SIZES = ["sm", "md", "icon"] as const;
export type ButtonSize = (typeof BUTTON_SIZES)[number];
