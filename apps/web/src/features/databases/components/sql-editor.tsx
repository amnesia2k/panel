import type * as Monaco from "monaco-editor";
import { useEffect, useRef, useState } from "react";
import { prefersPlainEditor } from "@/features/editor/phone";

type MonacoModule = typeof import("@/features/editor/monaco-setup");

interface SqlEditorProps {
  value: string;
  onChange: (value: string) => void;
  /** Ctrl/Cmd+Enter. */
  onRun: () => void;
  /** Table and schema names offered as completions, from the Browse tree. */
  names: readonly string[];
  /** Monaco's language: SQL, JSON for a MongoDB filter or pipeline, plain text for Flux (Monaco has no Flux). */
  language?: "sql" | "json" | "plaintext";
  /** What the box holds, for screen readers. */
  label?: string;
}

/**
 * The Query tab's SQL box: Monaco (loaded only when this tab opens, it is
 * several MB) with the database's table names as completions, or a plain
 * textarea on phones, where Monaco is hard to use by touch.
 */
export function SqlEditor({ value, onChange, onRun, names, language = "sql", label = "SQL" }: SqlEditorProps) {
  const [plain] = useState(prefersPlainEditor);
  if (plain) return <PlainSqlEditor value={value} onChange={onChange} onRun={onRun} label={label} />;
  return <MonacoSqlEditor value={value} onChange={onChange} onRun={onRun} names={names} language={language} label={label} />;
}

function PlainSqlEditor({ value, onChange, onRun, label }: Omit<SqlEditorProps, "names">) {
  return (
    <textarea
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          onRun();
        }
      }}
      rows={8}
      spellCheck={false}
      className="w-full rounded-md border border-input bg-surface p-3 font-mono text-sm"
    />
  );
}

function MonacoSqlEditor({ value, onChange, onRun, names, language = "sql", label }: SqlEditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<Monaco.editor.IStandaloneCodeEditor>(undefined);
  const [loaded, setLoaded] = useState<MonacoModule>();
  const [failed, setFailed] = useState(false);
  // Latest props, read from Monaco's listeners without re-creating the editor.
  const latest = useRef({ value, onChange, onRun, names });
  useEffect(() => {
    latest.current = { value, onChange, onRun, names };
  });

  useEffect(() => {
    let cancelled = false;
    import("@/features/editor/monaco-setup")
      .then((m) => {
        if (!cancelled) setLoaded(m);
      })
      .catch(() => setFailed(true));
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!loaded || !host.current) return;
    const { monaco, themeName } = loaded;
    const instance = monaco.editor.create(host.current, {
      value: latest.current.value,
      language,
      theme: themeName(),
      automaticLayout: true,
      fontFamily: '"JetBrains Mono Variable", ui-monospace, monospace',
      fontSize: 13,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      fixedOverflowWidgets: true,
      wordWrap: "on",
    });
    editor.current = instance;
    instance.onDidChangeModelContent(() => latest.current.onChange(instance.getValue()));
    instance.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => latest.current.onRun());
    const model = instance.getModel();
    // Completions for this editor only: Monaco's providers are global per language.
    const completions = monaco.languages.registerCompletionItemProvider(language, {
      provideCompletionItems: (target, position) => {
        if (target !== model) return { suggestions: [] };
        const word = target.getWordUntilPosition(position);
        const range = { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber, startColumn: word.startColumn, endColumn: word.endColumn };
        return {
          suggestions: latest.current.names.map((name) => ({ label: name, kind: monaco.languages.CompletionItemKind.Struct, insertText: name, range })),
        };
      },
    });
    const observer = new MutationObserver(() => monaco.editor.setTheme(themeName()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => {
      observer.disconnect();
      completions.dispose();
      instance.dispose();
      editor.current = undefined;
    };
    // The editor is created once; later values arrive through setValue below.
  }, [loaded, language]);

  // A statement picked from history or saved queries replaces the text.
  useEffect(() => {
    const instance = editor.current;
    if (instance && instance.getValue() !== value) instance.setValue(value);
  }, [value]);

  if (failed) return <PlainSqlEditor value={value} onChange={onChange} onRun={onRun} label={label} />;
  return <div ref={host} className="h-56 w-full overflow-hidden rounded-md border border-input" aria-label={label} />;
}
