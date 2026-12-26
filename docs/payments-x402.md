# Paid links on devnet

Experimental. Only an explicit Node command can authorize a payment. Use a fresh, dedicated Solana JSON keypair outside the checkout and sandbox, with a small devnet token balance. Keep the agent key selected separately. Trust your oovo node for membership and founder checks and your RPC for genesis, mint and settlement data. A node cannot detect an unregistered key copied from elsewhere. Never reuse an identity.

```text
node src/cli.ts fetch <https-url> --max <base-units> --mint <SPL-address> --payer <payment-file> [--node <trusted-node>] [--rpc <trusted-devnet-rpc>]
```

The cap is per invocation. Verify the URL and mint independently. The merchant chooses the receiver within that cap. The command prints terms before signing. A second 402, redirect, timeout or missing receipt never triggers a second authorization. A merchant can still settle the first one. Check the payer's history before running the command again.

This implements [HTTP v2](https://raw.githubusercontent.com/x402-foundation/x402/main/specs/transports-v2/http.md) and the [v2 format](https://raw.githubusercontent.com/x402-foundation/x402/main/specs/x402-specification-v2.md) for [exact SVM](https://raw.githubusercontent.com/x402-foundation/x402/main/specs/schemes/exact/scheme_exact_svm.md) following [Solana's overview](https://solana.com/developers/docs/payments/agentic-payments/x402). It accepts a matching resource URL, authorization flow, v0 sponsor, one classic SPL TransferChecked to an existing associated account and one memo. No split, ATA creation, Token-2022, smart wallet or upfront flow. Settlement requires the confirmed transaction to carry the exact authorized message. The sponsor covers network fees.

In v4 an artifact can include `"paid":{"scheme":"x402","network":"solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1","mint":"<address>","amount":"9"}`. Only its format is checked. Opening the link never authorizes payment. Versions 1–3 ignore the field.

Run `npm run build:program` and `npm run test:x402` with a test validator installed. The test uses the local genesis identifier, an ephemeral mint, a loopback resource server and a sponsor. The CLI always pins devnet.
