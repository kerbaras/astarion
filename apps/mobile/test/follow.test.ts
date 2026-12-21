import { describe, expect, it } from "vitest";
import { FeedFollow } from "../src/table/follow";

const VIEW = 600;
/** The metrics a scroll event carries when the reader sits `offset` px down a story `height` px tall. */
const at = (offset: number, height: number) => ({
  contentOffset: { y: offset }, contentSize: { height }, layoutMeasurement: { height: VIEW },
});
/** The feed's own follow-along scroll, as Feed starts it when the story grows. */
const follow = (feed: FeedFollow) => {
  if (!feed.pinned) return false;
  feed.following();
  return true;
};

describe("FeedFollow", () => {
  it("keeps following when iOS reports its own scroll ended before the newest line", () => {
    const feed = new FeedFollow();
    expect(follow(feed)).toBe(true); // the action lands; the feed animates to the old end (1400)
    // The roll result grows the story to 2600 mid-animation; UIKit ends the animation at 1400 and sends a scroll end.
    feed.momentumEnded(at(1400, 2600));
    expect(follow(feed)).toBe(true);
  });

  it("keeps following when Android cancels its own scroll to start the next one", () => {
    const feed = new FeedFollow();
    expect(follow(feed)).toBe(true); // animating from 800 to 1400
    expect(follow(feed)).toBe(true); // the story grew again; the new scroll cancels the old one mid-way
    feed.momentumEnded(at(1000, 2000)); // the cancelled animation's scroll end, sent mid-way
    expect(follow(feed)).toBe(true);
  });

  it("keeps following after a short drag that ends at the bottom with no fling", () => {
    const feed = new FeedFollow();
    feed.dragBegan();
    feed.dragEnded(at(1390, 2000));
    expect(follow(feed)).toBe(true);
    feed.momentumEnded(at(1400, 2600)); // the app's own scroll, ended short because the story grew again
    expect(follow(feed)).toBe(true);
  });

  it("stops following once the reader drags away from the end", () => {
    const feed = new FeedFollow();
    feed.dragBegan();
    feed.dragEnded(at(200, 2000));
    expect(follow(feed)).toBe(false);
  });

  it("stops following when the reader's fling coasts away from the end", () => {
    const feed = new FeedFollow();
    feed.dragBegan();
    feed.dragEnded(at(1350, 2000));
    feed.momentumEnded(at(300, 2000));
    expect(follow(feed)).toBe(false);
  });

  it("follows again once the reader scrolls back to the end", () => {
    const feed = new FeedFollow();
    feed.dragBegan();
    feed.dragEnded(at(200, 2000));
    feed.dragBegan();
    feed.dragEnded(at(1300, 2000));
    feed.momentumEnded(at(1400, 2000));
    expect(follow(feed)).toBe(true);
  });

  it("stops following when the reader's Android mouse wheel scrolls up away from the end, with no drag", () => {
    const feed = new FeedFollow();
    feed.scrolled(at(1400, 2000));
    feed.scrolled(at(1100, 2000)); // each wheel step moves the story up; Android sends momentum begin and end, never a drag
    feed.scrolled(at(800, 2000));
    feed.momentumEnded(at(800, 2000));
    expect(follow(feed)).toBe(false);
  });

  it("follows again once the reader's mouse wheel scrolls back down to the end", () => {
    const feed = new FeedFollow();
    feed.scrolled(at(1400, 2000));
    feed.scrolled(at(800, 2000));
    feed.momentumEnded(at(800, 2000));
    feed.scrolled(at(1400, 2000));
    feed.momentumEnded(at(1400, 2000));
    expect(follow(feed)).toBe(true);
  });

  it("keeps following while its own scroll moves down through scroll events", () => {
    const feed = new FeedFollow();
    feed.scrolled(at(800, 1400));
    expect(follow(feed)).toBe(true); // the story grew to 2000; the feed animates down from 800
    feed.scrolled(at(1000, 2000));
    feed.scrolled(at(1200, 2600)); // the roll result grows it again mid-animation
    feed.momentumEnded(at(1200, 2600));
    expect(follow(feed)).toBe(true);
  });

  it("keeps following when closing the keyboard pulls the offset up while it sits at the end", () => {
    const feed = new FeedFollow();
    feed.scrolled(at(1400, 2000));
    feed.scrolled(at(1100, 2000 - 300)); // the list grows by the keyboard's height and the offset clamps to the new end
    expect(follow(feed)).toBe(true);
    feed.momentumEnded(at(1200, 2600)); // its own scroll, ended short of a story that grew meanwhile
    expect(follow(feed)).toBe(true);
  });

  it("stops following when the reader taps the status bar to jump to the top", () => {
    const feed = new FeedFollow();
    feed.scrolledToTop();
    expect(follow(feed)).toBe(false);
  });
});
