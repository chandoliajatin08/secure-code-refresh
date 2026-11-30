import { describe, expect, it } from "vitest";
import { parsedIntentSchema } from "./intent-schema";

const credit = { intent: "udhaar", customer_name: "Sharma ji", amount: 500, items: [], reply: "Sharma ji ko 500 udhaar?" };
describe("Financial intent validation", () => {
  it("preserves a concrete customer and 500 credit amount", () => {
    expect(parsedIntentSchema.parse(credit)).toMatchObject({ customer_name: "Sharma ji", amount: 500, intent: "udhaar" });
  });
  it("rejects unknown actions instead of making a confirmation", () => {
    expect(parsedIntentSchema.safeParse({ ...credit, intent: "delete_all" }).success).toBe(false);
  });
  it("rejects negative transaction amounts", () => {
    expect(parsedIntentSchema.safeParse({ ...credit, amount: -500 }).success).toBe(false);
  });
  it("rejects non-finite quantities", () => {
    expect(parsedIntentSchema.safeParse({ ...credit, items: [{ name: "atta", qty: Infinity, unit: "kg" }] }).success).toBe(false);
  });
});