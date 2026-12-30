import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/refusal";

import { paymentKey, readPaymentNow } from "./use-payments";

describe("a payment read again to print from it", () => {
  const taken = { id: "p-1", reversedAt: null };
  const reversed = { id: "p-1", reversedAt: "2026-12-30T09:00:00.000Z" };

  /** The payment open on a panel, as `taken`, and each read of it the API is asked for, answered when the test says. */
  function open() {
    const answers: ((payment: unknown) => void)[] = [];
    vi.spyOn(api, "GET").mockImplementation((() => new Promise((resolve) => {
      answers.push(payment => resolve({ data: payment, response: new Response() }));
    })) as never);
    const queryClient = new QueryClient();
    queryClient.setQueryData(paymentKey("p-1"), taken);
    const panel = new QueryObserver(queryClient, {
      queryKey: paymentKey("p-1"),
      queryFn: () => unwrap(api.GET("/payments/{id}", { params: { path: { id: "p-1" } } })),
      staleTime: Number.POSITIVE_INFINITY,
    });
    const close = panel.subscribe(() => {});
    const asked = (times: number) => vi.waitFor(() => expect(answers).toHaveLength(times));
    return { queryClient, answers, asked, shown: () => queryClient.getQueryData(paymentKey("p-1")), close };
  }

  afterEach(() => vi.restoreAllMocks());

  it("is the newer read when one begins meanwhile: a late answer from before a reversal neither prints nor takes the reversal off the panel", async () => {
    const { queryClient, answers, asked, shown, close } = open();

    const printed = readPaymentNow(queryClient, "p-1");
    await asked(1);
    // Reversed on this panel, which reads the payment again.
    void queryClient.invalidateQueries({ queryKey: paymentKey("p-1") });
    await asked(2);
    answers[1](reversed);
    await vi.waitFor(() => expect(shown()).toEqual(reversed));
    answers[0](taken);

    expect(await printed).toEqual(reversed);
    expect(shown()).toEqual(reversed);
    close();
  });

  it("does not join a read begun before the press", async () => {
    const { queryClient, answers, asked, shown, close } = open();
    void queryClient.invalidateQueries({ queryKey: paymentKey("p-1") });
    await asked(1);

    const printed = readPaymentNow(queryClient, "p-1");
    await asked(2);
    answers[1](reversed);
    answers[0](taken);

    expect(await printed).toEqual(reversed);
    expect(shown()).toEqual(reversed);
    close();
  });

  it("pressed twice, is read for the second press, and the first never prints from what the panel showed before", async () => {
    const { queryClient, answers, asked, shown, close } = open();

    const first = readPaymentNow(queryClient, "p-1").catch(() => "nothing to print");
    await asked(1);
    const second = readPaymentNow(queryClient, "p-1");
    await asked(2);
    answers[1](reversed);
    answers[0](taken);

    expect([await first, await second]).toEqual(["nothing to print", reversed]);
    expect(shown()).toEqual(reversed);
    close();
  });
});
