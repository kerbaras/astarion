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
 * Whether the story keeps following its newest line. Only the reader's own scrolling unpins it: the feed's
 * follow-along scroll also ends with a momentum event (iOS when its animation ends, Android when it ends or is
 * cancelled by the next one), often short of a story that grew meanwhile, and that must not unpin it. The
 * follow-along scroll only ever moves down, so the reader is scrolling once they drag or the story moves up away
 * from the end, as an Android mouse wheel does with no drag at all.
 */
export class FeedFollow {
  pinned = true;
  /** The reader is scrolling and has not settled yet. */
  #reading = false;
  #offset = 0;

  dragBegan() {
    this.#reading = true;
  }

  scrolled(metrics: ScrollMetrics) {
    if (metrics.contentOffset.y < this.#offset && !nearEnd(metrics)) this.#reading = true;
    this.#offset = metrics.contentOffset.y;
  }

  dragEnded(metrics: ScrollMetrics) {
    this.pinned = nearEnd(metrics);
  }

  momentumEnded(metrics: ScrollMetrics) {
    if (this.#reading) {
      this.#reading = false;
      this.pinned = nearEnd(metrics);
    } else if (nearEnd(metrics)) {
      this.pinned = true;
    }
  }

  /** The feed starts its own scroll to the end: any scroll end from here on is its own. */
  following() {
    this.#reading = false;
  }

  scrolledToTop() {
    this.pinned = false;
  }
}
