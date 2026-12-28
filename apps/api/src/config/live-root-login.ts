/**
 * Whether root may log in to the panel (auth.allow_root). The helper
 * enforces it; the API keeps this copy for Settings › Access. It starts
 * from the config file and changes when the helper rewrote that file
 * (access.rootLogin), so the page never needs a restart to show it.
 */
export class LiveRootLogin {
  constructor(private value: boolean) {}

  get allowed(): boolean {
    return this.value;
  }

  set(allowed: boolean): void {
    this.value = allowed;
  }
}
