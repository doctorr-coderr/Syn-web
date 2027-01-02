import { describe, expect, it } from "vitest";
import { fillTemplate, firstNameOf, unknownPlaceholders } from "../../src/server/messaging/template";

const values = { first_name: "Dee", organisation: "Hope Fund", campaign_title: "Clean water" };

describe("message placeholders", () => {
  it("fills every known placeholder, with or without spaces inside the braces", () => {
    expect(fillTemplate("Hi {{first_name}}, {{ organisation }} thanks you for {{campaign_title}}.", values)).toBe("Hi Dee, Hope Fund thanks you for Clean water.");
  });
  it("finds unknown placeholders and stray braces, and accepts clean text", () => {
    expect(unknownPlaceholders("Hi {{first_name}}")).toEqual([]);
    expect(unknownPlaceholders("Hi {{nickname}} and {{amount}}")).toEqual(["nickname", "amount"]);
    expect(unknownPlaceholders("Hi {first_name}")).toEqual(["a stray { or }"]);
    expect(unknownPlaceholders("Hi {{first_name")).toEqual(["a stray { or }"]);
    expect(unknownPlaceholders("Hi {{}}")).toEqual(["(empty)"]);
  });
  it("never puts a donor's own text through the template again", () => {
    expect(fillTemplate("Hi {{first_name}}", { ...values, first_name: "{{organisation}}" })).toBe("Hi {{organisation}}");
  });
  it("takes the first word of a name", () => {
    expect(firstNameOf("  Dee   Donor ")).toBe("Dee");
    expect(firstNameOf("")).toBe("");
  });
});
