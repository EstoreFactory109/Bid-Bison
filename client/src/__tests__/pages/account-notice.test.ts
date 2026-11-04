import { describe, expect, it } from "vitest";
import { noticeParagraphs } from "../../component/account-notice/account-notice-modal";

describe("account notice", () => {
  it("splits the body into paragraphs on blank lines", () => {
    expect(noticeParagraphs("One.\n\nTwo\nstill two.\n\n\n  Three.  ")).toEqual(["One.", "Two\nstill two.", "Three."]);
    expect(noticeParagraphs("")).toEqual([]);
  });
});
