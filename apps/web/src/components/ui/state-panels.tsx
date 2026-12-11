interface LoadingStateProps {
  label?: string;
}

/** Inline loading text, announced to screen readers. */
export function LoadingState({ label = "Loading…" }: LoadingStateProps) {
  return (
    <p role="status" className="text-sm text-muted-foreground">
      {label}
    </p>
  );
}

interface ErrorStateProps {
  message: string;
}

/** Inline error text, announced immediately. */
export function ErrorState({ message }: ErrorStateProps) {
  return (
    <p role="alert" className="text-sm text-danger">
      {message}
    </p>
  );
}
