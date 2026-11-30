/**
 * Devnet tooling for Prydd Names.
 *
 *   register-parent [--sol N]  Buys <PRYDD_NAMES_PARENT>.sns for the authority,
 *                              paying in wrapped SOL. Wraps N SOL (default 1),
 *                              then unwraps whatever the purchase left over.
 *   claim <name> <owner>       Creates <name>.<parent>.sns owned by <owner>,
 *                              through the same adapter the backend uses.
 *   resolve <name>             Prints what <name>.<parent>.sns resolves to.
 *   release <name>             Takes the name back and deletes it.
 *
 * Reads PRYDD_NAMES_AUTHORITY_SECRET_KEY (base58) and, optionally,
 * PRYDD_NAMES_PARENT and PRYDD_NAMES_RPC_URL. Refuses to run unless
 * SOLANA_CLUSTER is devnet (the default here), because register-parent spends
 * the authority's money and the others move real names.
 *
 * Usage:
 *   PRYDD_NAMES_AUTHORITY_SECRET_KEY=... npx ts-node scripts/names-devnet.ts register-parent
 */
import type { ConfigService } from '@nestjs/config';
import { getBase58Encoder } from '@solana/kit';
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  sendAndConfirmTransaction,
} from '@solana/web3.js';
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createCloseAccountInstruction,
  createSyncNativeInstruction,
  getAssociatedTokenAddressSync,
  NATIVE_MINT,
} from '@solana/spl-token';
import { devnet } from '@bonfida/spl-name-service';
import { Web3NamesChain } from '../src/names/names-chain';

const env = {
  SOLANA_CLUSTER: process.env.SOLANA_CLUSTER ?? 'devnet',
  PRYDD_NAMES_PARENT: process.env.PRYDD_NAMES_PARENT ?? 'prydd',
  SOLANA_PUBLIC_RPC_URL:
    process.env.PRYDD_NAMES_RPC_URL ?? 'https://api.devnet.solana.com',
  PRYDD_NAMES_AUTHORITY_SECRET_KEY:
    process.env.PRYDD_NAMES_AUTHORITY_SECRET_KEY,
};

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

async function registerParent(sol: number): Promise<void> {
  const secret = env.PRYDD_NAMES_AUTHORITY_SECRET_KEY;
  if (!secret) fail('PRYDD_NAMES_AUTHORITY_SECRET_KEY is not set');
  const authority = Keypair.fromSecretKey(
    Uint8Array.from(getBase58Encoder().encode(secret)),
  );
  const connection = new Connection(env.SOLANA_PUBLIC_RPC_URL, 'confirmed');
  const parentKey = devnet.utils.getDomainKeySync(
    env.PRYDD_NAMES_PARENT,
  ).pubkey;
  if (await connection.getAccountInfo(parentKey)) {
    console.log(
      `${env.PRYDD_NAMES_PARENT}.sns already exists: ${parentKey.toBase58()}`,
    );
    return;
  }

  const wsol = getAssociatedTokenAddressSync(NATIVE_MINT, authority.publicKey);
  const wrap = new Transaction().add(
    createAssociatedTokenAccountIdempotentInstruction(
      authority.publicKey,
      wsol,
      authority.publicKey,
      NATIVE_MINT,
    ),
    SystemProgram.transfer({
      fromPubkey: authority.publicKey,
      toPubkey: wsol,
      lamports: Math.round(sol * LAMPORTS_PER_SOL),
    }),
    createSyncNativeInstruction(wsol),
  );
  console.log(
    `wrapping ${sol} SOL: ${await sendAndConfirmTransaction(connection, wrap, [authority])}`,
  );

  try {
    const register = new Transaction().add(
      ...(
        await devnet.bindings.registerDomainName(
          connection,
          env.PRYDD_NAMES_PARENT,
          0,
          authority.publicKey,
          wsol,
          NATIVE_MINT,
        )
      ).flat(),
    );
    console.log(
      `registered ${env.PRYDD_NAMES_PARENT}.sns: ${await sendAndConfirmTransaction(connection, register, [authority])}`,
    );
  } finally {
    const unwrap = new Transaction().add(
      createCloseAccountInstruction(
        wsol,
        authority.publicKey,
        authority.publicKey,
      ),
    );
    console.log(
      `unwrapped the rest: ${await sendAndConfirmTransaction(connection, unwrap, [authority])}`,
    );
  }
}

function chain(): Web3NamesChain {
  const config = {
    get: (key: keyof typeof env) => env[key],
    getOrThrow: (key: keyof typeof env) =>
      env[key] ?? fail(`${key} is not set`),
  } as unknown as ConfigService;
  return new Web3NamesChain(config);
}

async function main(): Promise<void> {
  if (env.SOLANA_CLUSTER !== 'devnet') fail('This script only runs on devnet.');
  const [command, ...args] = process.argv.slice(2);
  switch (command) {
    case 'register-parent': {
      const flag = args.indexOf('--sol');
      await registerParent(flag >= 0 ? Number(args[flag + 1]) : 1);
      return;
    }
    case 'claim': {
      const [name, owner] = args;
      if (!name || !owner) fail('usage: claim <name> <owner>');
      new PublicKey(owner);
      console.log(`claimed: ${await chain().claim(name, owner)}`);
      return;
    }
    case 'resolve': {
      const [name] = args;
      if (!name) fail('usage: resolve <name>');
      console.log((await chain().ownerOf(name)) ?? 'nothing');
      return;
    }
    case 'release': {
      const [name] = args;
      if (!name) fail('usage: release <name>');
      const names = chain();
      const owner =
        (await names.ownerOf(name)) ?? fail(`${name} does not exist`);
      console.log(`released: ${await names.release(name, owner)}`);
      return;
    }
    default:
      fail(
        'commands: register-parent [--sol N] | claim <name> <owner> | resolve <name> | release <name>',
      );
  }
}

void main();
