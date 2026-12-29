export type PaymentAnswer = "approved" | "declined" | "pending";

// What the product asks from whoever charges. The key identifies the attempt,
// so repeating it never charges twice.
export interface PaymentProvider {
  readonly name: string;
  charge(attempt: { key: string; invoice: string }): Promise<PaymentAnswer>;
}

// The only one that exists. It charges nobody and answers what the operator
// chose on the screen.
export const simulatedPayments = (answer: PaymentAnswer): PaymentProvider => ({
  name: "simulated",
  charge: () => Promise.resolve(answer),
});
