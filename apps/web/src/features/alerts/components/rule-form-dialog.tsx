import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { InlineError } from "@/components/ui/inline-error";
import { SelectField } from "@/components/ui/select";
import { TextField } from "@/components/ui/text-field";
import { RULE_KINDS, type AlertRule, type RuleInput, type RuleKind } from "../alerts-contracts";
import {
  CPU_MINUTES_MAX,
  CPU_MINUTES_MIN,
  defaultRuleName,
  describeRule,
  numberError,
  PERCENT_MAX,
  PERCENT_MIN,
  RULE_LABELS,
  TARGET_LABELS,
} from "../alerts-format";
import { useSaveRule } from "../alerts-hooks";

const KIND_OPTIONS = RULE_KINDS.map((kind) => ({ value: kind, label: RULE_LABELS[kind] }));
const DEFAULT_PERCENT: Partial<Record<RuleKind, string>> = { disk: "90", cpu: "90" };
const DEFAULT_CPU_MINUTES = "5";
/** No spaces, as the API asks. */
const TARGET_PATTERN = /^[A-Za-z0-9_.@:/-]*$/;

interface RuleFormDialogProps {
  /** The rule being changed; a new one when absent. */
  rule?: AlertRule;
  onClose: () => void;
}

/** Add or change one alert rule. */
export function RuleFormDialog({ rule, onClose }: RuleFormDialogProps) {
  const save = useSaveRule();
  const [kind, setKind] = useState<RuleKind>(rule?.kind ?? "disk");
  const [name, setName] = useState(rule?.name ?? defaultRuleName("disk"));
  const [threshold, setThreshold] = useState(rule?.threshold?.toString() ?? DEFAULT_PERCENT.disk ?? "");
  const [minutes, setMinutes] = useState(rule?.durationMinutes?.toString() ?? DEFAULT_CPU_MINUTES);
  const [target, setTarget] = useState(rule?.target ?? "");
  const [enabled, setEnabled] = useState(rule?.enabled ?? true);
  const [error, setError] = useState<string>();
  const [touched, setTouched] = useState(false);

  const usesPercent = kind === "disk" || kind === "cpu";
  const thresholdError = usesPercent ? numberError(threshold, PERCENT_MIN, PERCENT_MAX) : undefined;
  const minutesError = kind === "cpu" ? numberError(minutes, CPU_MINUTES_MIN, CPU_MINUTES_MAX) : undefined;
  const targetField = TARGET_LABELS[kind];
  const targetError = TARGET_PATTERN.test(target.trim()) ? undefined : "No spaces: a single mount, service, container or domain.";
  const nameError = name.trim() === "" ? "Give it a name." : undefined;
  const invalid = Boolean(thresholdError ?? minutesError ?? targetError ?? nameError);

  const pickKind = (next: string) => {
    const nextKind = next as RuleKind;
    // Keep a name the user typed; replace the one we filled in.
    if (name === defaultRuleName(kind)) setName(defaultRuleName(nextKind));
    setThreshold(DEFAULT_PERCENT[nextKind] ?? "");
    setTarget("");
    setKind(nextKind);
  };

  const input: RuleInput = {
    kind,
    name: name.trim(),
    enabled,
    ...(usesPercent && !thresholdError ? { threshold: Number(threshold) } : {}),
    ...(kind === "cpu" && !minutesError ? { durationMinutes: Number(minutes) } : {}),
    ...(targetField && target.trim() ? { target: target.trim() } : {}),
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setTouched(true);
    if (invalid) return;
    setError(undefined);
    try {
      await save.mutateAsync({ rule: input, id: rule?.id });
      onClose();
    } catch (failure: unknown) {
      setError(failure instanceof Error ? failure.message : "Saving failed.");
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={rule ? "Change rule" : "Add a rule"}
      description={describeRule({ kind, threshold: Number(threshold) || null, durationMinutes: Number(minutes) || null, target: target.trim() })}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="alert-rule-form" isPending={save.isPending} pendingLabel="Saving…">
            Save rule
          </Button>
        </>
      }
    >
      <form id="alert-rule-form" onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
        <SelectField label="Alert when" value={kind} options={KIND_OPTIONS} onChange={pickKind} disabled={rule !== undefined} hint={rule ? "To watch something else, add a new rule." : undefined} />
        <TextField label="Name" value={name} maxLength={80} onChange={(event) => setName(event.target.value)} error={touched ? nameError : undefined} />
        {usesPercent ? (
          <TextField
            label={kind === "disk" ? "Alert above (% full)" : "Alert above (% busy)"}
            inputMode="numeric"
            value={threshold}
            onChange={(event) => setThreshold(event.target.value.trim())}
            error={touched || threshold !== "" ? thresholdError : undefined}
          />
        ) : null}
        {kind === "cpu" ? (
          <TextField
            label="For at least (minutes)"
            inputMode="numeric"
            value={minutes}
            onChange={(event) => setMinutes(event.target.value.trim())}
            error={touched || minutes !== "" ? minutesError : undefined}
            hint="A short burst (a deploy, a backup) is normal; this waits until it lasts."
          />
        ) : null}
        {targetField ? (
          <TextField
            label={targetField.label}
            className="font-mono"
            value={target}
            placeholder={targetField.placeholder}
            onChange={(event) => setTarget(event.target.value)}
            error={targetError}
            hint="Leave empty to watch them all."
          />
        ) : null}
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="h-4 w-4 accent-signal-strong" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
          On
        </label>
        {error ? <InlineError>{error}</InlineError> : null}
      </form>
    </Dialog>
  );
}
