import { test, expect } from "bun:test";
import { EventQueue } from "../src/internal/eventQueue.ts";

test("buffers values pushed before consumption", async () => {
  const q = new EventQueue<number>();
  q.push(1);
  q.push(2);
  q.close();
  const seen: number[] = [];
  for await (const v of q) seen.push(v);
  expect(seen).toEqual([1, 2]);
});

test("delivers values pushed after consumer is waiting", async () => {
  const q = new EventQueue<number>();
  const seen: number[] = [];
  const consumer = (async () => {
    for await (const v of q) seen.push(v);
  })();
  q.push(10);
  await Promise.resolve();
  q.push(20);
  q.close();
  await consumer;
  expect(seen).toEqual([10, 20]);
});

test("fail() surfaces an error to the consumer", async () => {
  const q = new EventQueue<number>();
  q.fail(new Error("boom"));
  await expect(
    (async () => {
      for await (const _ of q) void _;
    })(),
  ).rejects.toThrow("boom");
});
