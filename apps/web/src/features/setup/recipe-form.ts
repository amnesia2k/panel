import type { RecipeDetail, RecipeInput, RecipeInputs } from "./setup-contracts";

/** What a field holds while it is edited: numbers stay text until submitted. */
export type FieldValue = string | string[] | boolean;
export type FormValues = Record<string, FieldValue>;

/**
 * The form as it first appears: what was last applied, else the recipe's
 * defaults. A saved value of the wrong type (the recipe changed) is ignored.
 */
export function initialValues(recipe: RecipeDetail, last: Record<string, unknown> = {}): FormValues {
  return Object.fromEntries(recipe.inputs.map((input) => [input.name, initialValue(input, last[input.name])]));
}

/**
 * Where a per-account recipe's form starts when nothing was applied yet: the
 * person logged in (the account they most likely want it for), else an
 * account it is already done for. Root is never suggested: these recipes
 * refuse it.
 */
export function accountStart(recipe: RecipeDetail, me: string | undefined, doneFor: readonly string[] = []): Record<string, unknown> | undefined {
  if (!recipe.accountInput) return undefined;
  const account = me && me !== "root" ? me : doneFor[0];
  return account ? { [recipe.accountInput]: account } : undefined;
}

function initialValue(input: RecipeInput, saved?: unknown): FieldValue {
  return asField(input, saved) ?? asField(input, input.default) ?? emptyField(input);
}

/** The value as this input's field holds it, or undefined if it has the wrong type. */
function asField(input: RecipeInput, value: unknown): FieldValue | undefined {
  switch (input.type) {
    case "bool":
      return typeof value === "boolean" ? value : undefined;
    case "choices":
      return Array.isArray(value) && value.every((item) => typeof item === "string") ? (value as string[]) : undefined;
    case "port":
    case "integer":
      return typeof value === "number" ? String(value) : undefined;
    default:
      return typeof value === "string" ? value : undefined;
  }
}

function emptyField(input: RecipeInput): FieldValue {
  if (input.type === "bool") return false;
  return input.type === "choices" ? [] : "";
}

export interface FormResult {
  inputs: RecipeInputs;
  /** Field name → message, for what can be told without asking the server. */
  errors: Record<string, string>;
}

/**
 * Turns the form into the inputs the API takes. Only checks what the browser
 * can (a number field holding a number); the helper checks everything else
 * and its messages are shown the same way.
 */
export function toInputs(recipe: RecipeDetail, values: FormValues): FormResult {
  const inputs: RecipeInputs = {};
  const errors: Record<string, string> = {};
  for (const input of recipe.inputs) {
    const value = values[input.name] ?? initialValue(input);
    if (input.type === "port" || input.type === "integer") {
      const text = typeof value === "string" ? value.trim() : "";
      if (text === "") continue; // the helper uses the default, or says it is required
      if (!/^-?\d+$/.test(text) || !Number.isSafeInteger(Number(text))) {
        errors[input.name] = "Enter a whole number.";
        continue;
      }
      inputs[input.name] = Number(text);
      continue;
    }
    if (input.type === "password") {
      // Never trimmed: spaces are part of a password.
      if (typeof value === "string" && value !== "") inputs[input.name] = value;
      continue;
    }
    if (typeof value === "string") {
      const text = value.trim();
      if (text !== "") inputs[input.name] = text;
      continue;
    }
    inputs[input.name] = value;
  }
  return { inputs, errors };
}
