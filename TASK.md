### Contract responsibilities
Implement the smallest possible confidential payment contract with these functions:

1. `createPaymentCommitment`
   - creates a commitment for a payment intent
   - records only the commitment hash on-chain

2. `verifyPaymentProof`
   - verifies a zero-knowledge proof
   - checks the payment commitment matches the proof inputs
   - checks the merchant target matches
   - checks the amount matches
   - confirms the proof is valid

3. `consumeReceipt`
   - marks a receipt/nullifier as used
   - blocks replay

### Contract rules
- No raw identity fields on-chain.
- No raw payment memo or invoice text on-chain.
- No duplicate receipt use.
- Every verification action should emit a minimal public record.

### Deliverables
- One compact contract file.
- One or more helper functions if required.
- A successful local compile.
