import { Toast } from "../design/astarion";
import type { ToastProps } from "../design/astarion";

export type NoticeItem = Omit<ToastProps, "className"> & {
  id: string;
  /** Stays until its cause clears instead of leaving by itself. */
  sticky?: boolean;
  alert?: boolean;
};

/** One toast over the top bar that says what just happened, then leaves by itself. */
export function Notice({ notice }: { notice: NoticeItem }) {
  const { id: _id, sticky: _sticky, alert, ...toast } = notice;
  return (
    <div className={`notice-slot${alert ? " is-alert" : ""}`} role={alert ? "alert" : undefined}>
      <Toast {...toast} />
    </div>
  );
}
