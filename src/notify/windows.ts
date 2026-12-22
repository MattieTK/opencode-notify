import type { Notifier, NotificationOptions, NotificationResult } from "./types";

/**
 * Windows notifier using powertoast for native toast notifications.
 * Provides action button support on Windows 10 1709+.
 */
export class WindowsNotifier implements Notifier {
  private powertoast: PowerToastModule | null = null;

  async isAvailable(): Promise<boolean> {
    // Check Windows version (needs 10.0.16299 / 1709 or later)
    if (process.platform !== "win32") {
      return false;
    }

    try {
      this.powertoast = await import("powertoast");
      return true;
    } catch {
      return false;
    }
  }

  async notify(options: NotificationOptions): Promise<NotificationResult> {
    if (!this.powertoast) {
      throw new Error("powertoast module not available");
    }

    const { Toast, isWinRTAvailable } = this.powertoast;

    return new Promise((resolve) => {
      const toast = new Toast({
        title: options.title,
        message: options.message,
        // No `aumid`: ours is not registered, and some Windows versions drop toasts sent with an
        // unregistered one. powertoast's default is always present.
        button: this.buildToastButtons(options.actions),
        audio:
          options.sound !== undefined
            ? this.mapSoundToWindows(options.sound)
            : undefined,
      });

      // powertoast passes the clicked button's launch string, or "" for a click on the toast
      // body. Only a button may answer a permission request.
      toast.on("activated", (launch: string) => {
        resolve({
          action: launch ? this.normaliseAction(launch) : "view",
          activated: true,
        });
      });

      const dismissed = () => resolve({ action: "dismissed", activated: false });
      toast.on("dismissed", dismissed);

      // Without WinRT bindings, show() waits for PowerShell to exit, and PowerShell older than 7.1
      // reports no events at all. Nothing more can arrive by then, so settle the promise.
      toast.show().then(() => {
        if (!isWinRTAvailable) dismissed();
      }, dismissed);
    });
  }

  private buildToastButtons(actions?: string[]): ToastButton[] | undefined {
    if (!actions || actions.length === 0) {
      return undefined;
    }

    return actions.map((label) => ({
      text: label,
      // powertoast treats a plain string as a protocol URI, so the type must be explicit
      activation: { type: "background", launch: label.toLowerCase() },
    }));
  }

  private mapSoundToWindows(macSound?: string): string {
    // Map macOS sound names to Windows toast sounds
    const soundMap: Record<string, string> = {
      Submarine: "ms-winsoundevent:Notification.Default",
      Glass: "ms-winsoundevent:Notification.IM",
      Basso: "ms-winsoundevent:Notification.Reminder",
      Ping: "ms-winsoundevent:Notification.Mail",
      Pop: "ms-winsoundevent:Notification.SMS",
    };

    return soundMap[macSound ?? ""] ?? "ms-winsoundevent:Notification.Default";
  }

  private normaliseAction(actionArg: string): string {
    const lowered = actionArg.toLowerCase();

    if (lowered === "accept") return "accept";
    if (lowered === "always") return "always";
    if (lowered === "reject") return "reject";

    return actionArg;
  }
}

interface ToastButton {
  text: string;
  activation: { type: "background"; launch: string };
}

// Type for the optional powertoast module
interface PowerToastModule {
  isWinRTAvailable: boolean;
  Toast: new (options: {
    title: string;
    message: string;
    button?: ToastButton[];
    audio?: string;
  }) => {
    on(
      event: "activated",
      callback: (launch: string) => void
    ): void;
    on(
      event: "dismissed",
      callback: (reason: string) => void
    ): void;
    show(): Promise<void>;
  };
}
