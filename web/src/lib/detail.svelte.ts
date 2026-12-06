/** Which game's detail panel is open (one at a time, from anywhere in the app). */
class Detail {
  appId = $state<number | null>(null);
  /** Element to return focus to when the panel closes. */
  private opener: HTMLElement | null = null;

  open(appId: number) {
    this.opener = document.activeElement as HTMLElement | null;
    this.appId = appId;
  }
  close() {
    this.appId = null;
    this.opener?.focus?.();
    this.opener = null;
  }
}

export const detail = new Detail();
