import { Icon } from "../design/Icon";
import type { IconName } from "../design/Icon";

export type NoticeItem = {
  id: string;
  /** A disc letter, or a glyph for the table itself. */
  lead: { letter: string } | { icon: IconName };
  title: string;
  /** Dimmed words after the title on the same line, as in "Bruno · Persuasión". */
  dim?: string;
  sub?: string;
  subIcon?: IconName;
  /** A number with one word: a roll's total and its outcome. */
  num?: { value: string; word?: string };
  aside?: { icon: IconName; text: string };
  /** The natural 20 only. */
  inverse?: boolean;
  /** Stays until its cause clears instead of leaving by itself. */
  sticky?: boolean;
  alert?: boolean;
  onClick?: () => void;
};

/** One pill over the header that says what just happened, then leaves by itself. */
export function Notice({ notice }: { notice: NoticeItem }) {
  const body = (
    <>
      <span className="m-notice__lead">{"letter" in notice.lead ? notice.lead.letter : <Icon name={notice.lead.icon} />}</span>
      <span className="m-notice__text">
        <span><b>{notice.title}</b>{notice.dim && <> <span className="m-notice__dim">{notice.dim}</span></>}</span>
        {notice.sub && (
          <span className="m-notice__sub">{notice.subIcon && <Icon name={notice.subIcon} />}<span>{notice.sub}</span></span>
        )}
      </span>
      {notice.num && <span className="m-notice__num">{notice.num.value}{notice.num.word && <small>{notice.num.word}</small>}</span>}
      {notice.aside && <span className="m-notice__aside"><Icon name={notice.aside.icon} /><span>{notice.aside.text}</span></span>}
    </>
  );
  const className = `m-notice table-notice${notice.inverse ? " m-notice--inverse" : ""}`;
  return (
    <div className="notice-slot" role={notice.alert ? "alert" : "status"}>
      {notice.onClick
        ? <button type="button" className={`${className} notice-button`} onClick={notice.onClick}>{body}</button>
        : <div className={className}>{body}</div>}
    </div>
  );
}
