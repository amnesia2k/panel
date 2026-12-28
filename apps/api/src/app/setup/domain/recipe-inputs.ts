import {
  INPUT_NAME_PATTERN,
  LONG_INPUT_LENGTHS,
  MAX_INPUT_LIST_LENGTH,
  MAX_INPUT_STRING_LENGTH,
  MAX_INPUTS,
} from '../setup.constants';

/** One form value: text, a set of options, a number or a switch. */
export type RecipeInputValue = string | string[] | number | boolean;
export type RecipeInputs = Record<string, RecipeInputValue>;

/**
 * Checks the shape of a recipe form before it reaches the helper. The helper
 * validates every value against the recipe's own rules; this only rejects
 * what no recipe could accept (nested objects, huge strings, odd names).
 */
export function isRecipeInputs(value: unknown): value is RecipeInputs {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return false;
  if (Object.getPrototypeOf(value) !== Object.prototype) return false;
  const entries = Object.entries(value);
  if (entries.length > MAX_INPUTS) return false;
  return entries.every(
    ([name, v]) =>
      INPUT_NAME_PATTERN.test(name) &&
      isInputValue(v, LONG_INPUT_LENGTHS[name] ?? MAX_INPUT_STRING_LENGTH),
  );
}

function isInputValue(value: unknown, maxLength: number): boolean {
  if (typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isSafeInteger(value);
  if (typeof value === 'string') return value.length <= maxLength;
  return (
    Array.isArray(value) &&
    value.length <= MAX_INPUT_LIST_LENGTH &&
    value.every(isShortString)
  );
}

function isShortString(value: unknown): boolean {
  return typeof value === 'string' && value.length <= MAX_INPUT_STRING_LENGTH;
}
