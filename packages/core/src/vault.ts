import { z } from "zod";

// Backup and GET carry only the encrypted envelope. Write credentials are PUT-only.
export const VAULT_LIMIT = 4 * 1024 * 1024;
const encoded = z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/).refine(value => value.length % 4 === 0);
const wrapped = z.strictObject({ iv: z.string().regex(/^[A-Za-z0-9+/]{16}$/), data: z.string().regex(/^[A-Za-z0-9+/]{64}$/) });
export const VaultEnvelopeSchema = z.strictObject({
  version: z.literal(1),
  salt: encoded.length(24).endsWith("=="),
  password: wrapped,
  recovery: wrapped,
  iv: z.string().regex(/^[A-Za-z0-9+/]{16}$/),
  data: encoded.min(24).max(VAULT_LIMIT),
});
export type VaultEnvelope = z.infer<typeof VaultEnvelopeSchema>;
export const VaultSnapshotSchema = z.strictObject({
  revision: z.number().int().nonnegative(),
  envelope: VaultEnvelopeSchema,
});
export type VaultSnapshot = z.infer<typeof VaultSnapshotSchema>;

// The encrypted snapshot holds the next random token. The server gets
// its digest and accepts the previous token once, on the next write.
export const VaultWriteSchema = VaultSnapshotSchema.extend({
  proof: z.string().regex(/^[A-Za-z0-9+/]{43}=$/).nullable(),
  nextHash: z.string().regex(/^[a-f0-9]{64}$/),
}).refine(({ revision, proof }) => (revision === 0) === (proof === null));
export type VaultWrite = z.infer<typeof VaultWriteSchema>;
