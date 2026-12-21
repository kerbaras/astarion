/** What a scroll event says about where the reader is. */
export type ScrollMetrics = {
  contentOffset: { y: number };
  contentSize: { height: number };
  layoutMeasurement: { height: number };
};

/** How close to the newest line still counts as reading it. */
const NEAR_END = 120;

const nearEnd = ({ contentOffset, contentSize, layoutMeasurement }: ScrollMetrics) =>
  contentSize.height - contentOffset.y - layoutMeasurement.height < NEAR_END;

/**
 * Whether the story keeps following its newest line. Only the reader's own scrolling decides: the feed's
 * follow-along scroll also ends with a momentum event (iOS when its animation ends, Android when it ends or is
 * cancelled by the next one), often short of a story that grew meanwhile, and that must not unpin it.
 */
export class FeedFollow {
  pinned = true;
  /** A drag is under way, or the fling it started has not settled yet. */
  #reading = false;

  dragBegan() {
    this.#reading = true;
  }

  dragEnded(metrics: ScrollMetrics) {
    this.pinned = nearEnd(metrics);
  }

  momentumEnded(metrics: ScrollMetrics) {
    if (!this.#reading) return;
    this.#reading = false;
    this.pinned = nearEnd(metrics);
  }

  /** The feed starts its own scroll to the end: any scroll end from here on is its own. */
  following() {
    this.#reading = false;
  }

  scrolledToTop() {
    this.pinned = false;
  }
}
