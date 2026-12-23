// protocol.js — Token-2022 buyback & burn protocol + launchpad.
//
// Browser module. All instructions are built client-side and signed by the
// CONNECTED WALLET (Phantom/Solflare/Backpack) via provider.signAndSendTransaction.
// No private keys live in the app. Uses @solana/spl-token (verified APIs
// against the installed version: TOKEN_2022_PROGRAM_ID, createInitializeMintInstruction,
// createAssociatedTokenAccountInstruction, createTransferCheckedInstruction,
// createBurnCheckedInstruction, getAssociatedTokenAddress, getMint, getAccount).
import {
  Connection,
  Transaction,
  SystemProgram,
  PublicKey,
  Keypair,
} from '@solana/web3.js'
import {
  TOKEN_2022_PROGRAM_ID,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  createInitializeMintInstruction,
  createAssociatedTokenAccountInstruction,
  createMintToInstruction,
  createTransferCheckedInstruction,
  createBurnCheckedInstruction,
  getAssociatedTokenAddress,
  getMint,
  getAccount,
} from '@solana/spl-token'

// ── helpers ──────────────────────────────────────────────────────────
const b58 = (s) => {
  const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
  let bytes = [0]
  for (const ch of String(s)) {
    const idx = alphabet.indexOf(ch)
    if (idx < 0) throw new Error(`invalid base58 char: ${ch}`)
    let carry = idx
    for (let j = 0; j < bytes.length; j++) {
      carry += bytes[j] * 58
      bytes[j] = carry & 0xff
      carry >>= 8
    }
    while (carry) { bytes.push(carry & 0xff); carry >>= 8 }
  }
  for (const ch of String(s)) {
    if (ch !== '1') break
    bytes.push(0)
  }
  return new Uint8Array(bytes.reverse())
}

export function isValidMint(address) {
  try {
    const s = String(address)
    if (!s || s.length < 32 || s.length > 44) return false
    new PublicKey(b58(s))
    return true
  } catch (_) {
    return false
  }
}

// Send a transaction through the connected wallet (never through a local key).
export async function sendViaWallet(connection, provider, tx) {
  if (!provider?.signAndSendTransaction) {
    throw new Error('wallet does not support signAndSendTransaction')
  }
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed')
  tx.recentBlockhash = blockhash
  tx.feePayer = provider.publicKey
  const sig = await provider.signAndSendTransaction(tx)
  await connection.confirmTransaction(
    { signature: sig, blockhash, lastValidBlockHeight },
    'confirmed',
  )
  return sig
}

// ── Launchpad: create a Token-2022 mint ──────────────────────────────
// mintKeypair is generated client-side; the wallet pays rent + signs.
export async function createMint(connection, provider, { decimals = 9, mintAuthority, freezeAuthority }) {
  const mintKeypair = Keypair.generate()
  const lamports = await connection.getMinimumBalanceForRentExemptMint()
  const tx = new Transaction().add(
    SystemProgram.createAccount({
      fromPubkey: provider.publicKey,
      newAccountPubkey: mintKeypair.publicKey,
      space: 82, // Token-2022 Mint account size (no extensions)
      lamports,
      programId: TOKEN_2022_PROGRAM_ID,
    }),
    createInitializeMintInstruction(
      mintKeypair.publicKey,
      decimals,
      mintAuthority || provider.publicKey,
      freezeAuthority || provider.publicKey,
      TOKEN_2022_PROGRAM_ID,
    ),
  )
  tx.partialSign(mintKeypair)
  const sig = await sendViaWallet(connection, provider, tx)
  return { mint: mintKeypair.publicKey.toBase58(), signature: sig }
}

// ── Mint initial supply to the connected wallet's ATA ────────────────
export async function mintSupply(connection, provider, mintAddress, amountUi, decimals = 9) {
  const mint = new PublicKey(mintAddress)
  const owner = provider.publicKey
  const ata = await getAssociatedTokenAddress(mint, owner, false, TOKEN_2022_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID)
  const baseUnits = BigInt(Math.round(Number(amountUi) * 10 ** decimals))
  const info = await getMint(connection, mint, 'confirmed', TOKEN_2022_PROGRAM_ID)
  const tx = new Transaction()
  // create ATA if it does not exist
  const acct = await connection.getAccountInfo(ata).catch(() => null)
  if (!acct) {
    tx.add(createAssociatedTokenAccountInstruction(owner, ata, owner, mint, TOKEN_2022_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID))
  }
  // mintTo — createMintToInstruction imported statically above
  tx.add(
    createMintToInstruction(
      mint,
      ata,
      owner,
      baseUnits,
      [],
      TOKEN_2022_PROGRAM_ID,
    ),
  )
  const sig = await sendViaWallet(connection, provider, tx)
  return { ata: ata.toBase58(), baseUnits: baseUnits.toString(), decimals, supplyDecimals: info.decimals, signature: sig }
}

// ── Burn tokens (checked) ────────────────────────────────────────────
export async function burnTokens(connection, provider, mintAddress, amountUi, decimals = 9) {
  const mint = new PublicKey(mintAddress)
  const owner = provider.publicKey
  const ata = await getAssociatedTokenAddress(mint, owner, false, TOKEN_2022_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID)
  const baseUnits = BigInt(Math.round(Number(amountUi) * 10 ** decimals))
  const tx = new Transaction().add(
    createBurnCheckedInstruction(
      ata,
      mint,
      owner,
      baseUnits,
      decimals,
      [],
      TOKEN_2022_PROGRAM_ID,
    ),
  )
  const sig = await sendViaWallet(connection, provider, tx)
  return { ata: ata.toBase58(), burned: baseUnits.toString(), signature: sig }
}

// ── Transfer tokens (checked) — e.g. send buyback proceeds / stake ───
export async function transferTokens(connection, provider, mintAddress, toAddress, amountUi, decimals = 9) {
  const mint = new PublicKey(mintAddress)
  const owner = provider.publicKey
  const dest = new PublicKey(toAddress)
  const srcAta = await getAssociatedTokenAddress(mint, owner, false, TOKEN_2022_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID)
  const destAta = await getAssociatedTokenAddress(mint, dest, false, TOKEN_2022_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID)
  const baseUnits = BigInt(Math.round(Number(amountUi) * 10 ** decimals))
  const tx = new Transaction()
  const destAcct = await connection.getAccountInfo(destAta).catch(() => null)
  if (!destAcct) {
    tx.add(createAssociatedTokenAccountInstruction(owner, destAta, dest, mint, TOKEN_2022_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID))
  }
  tx.add(
    createTransferCheckedInstruction(
      srcAta,
      mint,
      destAta,
      owner,
      baseUnits,
      decimals,
      [],
      TOKEN_2022_PROGRAM_ID,
    ),
  )
  const sig = await sendViaWallet(connection, provider, tx)
  return { srcAta: srcAta.toBase58(), destAta: destAta.toBase58(), transferred: baseUnits.toString(), signature: sig }
}

// ── Read mint metadata + holder balance ──────────────────────────────
export async function readMint(connection, mintAddress) {
  const mint = new PublicKey(mintAddress)
  const info = await getMint(connection, mint, 'confirmed', TOKEN_2022_PROGRAM_ID)
  return {
    address: mintAddress,
    decimals: info.decimals,
    supply: info.supply.toString(),
    uiSupply: Number(info.supply) / 10 ** info.decimals,
    mintAuthority: info.mintAuthority?.toBase58() || null,
    freezeAuthority: info.freezeAuthority?.toBase58() || null,
    tlvDataLength: (info.tlvData && info.tlvData.length) || 0,
  }
}

export async function readTokenBalance(connection, ownerAddress, mintAddress) {
  const mint = new PublicKey(mintAddress)
  const owner = new PublicKey(ownerAddress)
  try {
    const ata = await getAssociatedTokenAddress(mint, owner, false, TOKEN_2022_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID)
    const acct = await getAccount(connection, ata, 'confirmed', TOKEN_2022_PROGRAM_ID)
    return { ata: ata.toBase58(), amount: acct.amount.toString(), uiAmount: Number(acct.amount) / 10 ** acct.decimals || 0, decimals: acct.decimals }
  } catch (_) {
    return { ata: null, amount: '0', uiAmount: 0, decimals: 0 }
  }
}
