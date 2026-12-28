import type * as Monaco from "monaco-editor";
import { useEffect, useRef, useState } from "react";
import { LoadingState } from "@/components/ui/state-panels";
import { prefersPlainEditor } from "../phone";

type MonacoModule = typeof import("../monaco-setup");

interface TextEditorProps {
  label: string;
  value: string;
  /** A Monaco language id ("nginx"). */
  language: string;
  onChange: (value: string) => void;
  /** CSS height of the editor. */
  height?: string;
}

/**
 * One text in Monaco, for a form that needs a real editor (a site's Nginx
 * configuration) without the file editor's tabs and language servers.
 * Phones, and a Monaco that fails to load, get a textarea: the text is
 * what matters, highlighting is a bonus.
 */
export function TextEditor({ label, value, language, onChange, height = "28rem" }: TextEditorProps) {
  const [plain] = useState(prefersPlainEditor);
  const host = useRef<HTMLDivElement>(null);
  const [loaded, setLoaded] = useState<MonacoModule>();
  const [failed, setFailed] = useState(false);
  const editor = useRef<Monaco.editor.IStandaloneCodeEditor>(undefined);
  const latest = useRef(onChange);
  useEffect(() => {
    latest.current = onChange;
  });

  useEffect(() => {
    if (plain) return;
    let cancelled = false;
    import("../monaco-setup")
      .then((m) => {
        if (!cancelled) setLoaded(m);
      })
      .catch(() => setFailed(true));
    return () => {
      cancelled = true;
    };
  }, [plain]);

  useEffect(() => {
    if (!loaded || !host.current) return;
    const { monaco, themeName } = loaded;
    const model = monaco.editor.createModel(value, language);
    const instance = monaco.editor.create(host.current, {
      model,
      theme: themeName(),
      automaticLayout: true,
      fontFamily: '"JetBrains Mono Variable", ui-monospace, monospace',
      fontSize: 13,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      fixedOverflowWidgets: true,
      ariaLabel: label,
    });
    editor.current = instance;
    const sub = model.onDidChangeContent(() => latest.current(model.getValue()));
    const observer = new MutationObserver(() => monaco.editor.setTheme(themeName()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => {
      observer.disconnect();
      sub.dispose();
      instance.dispose();
      model.dispose();
      editor.current = undefined;
    };
    // The editor is made once; later values arrive through the effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded]);

  // A value set from outside (Rebuild from the form) replaces the text.
  useEffect(() => {
    const model = editor.current?.getModel();
    if (model && model.getValue() !== value) model.setValue(value);
  }, [value]);

  if (plain || failed) {
    return (
      <textarea
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        spellCheck={false}
        autoCapitalize="none"
        autoCorrect="off"
        wrap="off"
        style={{ height }}
        className="w-full resize-y rounded-md border border-input bg-surface p-3 font-mono text-xs leading-relaxed"
      />
    );
  }
  return (
    <div className="relative overflow-hidden rounded-md border border-input" style={{ height }}>
      {loaded ? null : (
        <div className="absolute inset-0 grid place-items-center">
          <LoadingState label="Loading the editor…" />
        </div>
      )}
      <div ref={host} className="h-full w-full" />
    </div>
  );
}
