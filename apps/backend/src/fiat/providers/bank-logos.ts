/**
 * Payout bank code to the logo the app bundles for it, so the app shows a
 * monogram for any bank missing here. PAJ sends carry NIBSS NIP institution
 * codes and Paycrest sends carry Paycrest's letter codes, so both are kept.
 */
export const BANK_LOGO_KEYS: Readonly<Record<string, string>> = {
  '000013': 'gtbank',
  '000014': 'access-bank',
  '000005': 'access-bank',
  '100004': 'opay',
  '000015': 'zenith-bank',
  '000016': 'first-bank',
  '000004': 'uba',
  '090405': 'moniepoint',
  '090267': 'kuda',
  '000003': 'fcmb',
  '000007': 'fidelity-bank',
  '000001': 'sterling-bank',
  '000018': 'union-bank',
  '000012': 'stanbic-ibtc',
  '000010': 'ecobank',
  '000008': 'polaris-bank',
  '000002': 'keystone-bank',
  '000023': 'providus-bank',
  '000020': 'heritage-bank',
  '000011': 'unity-bank',
  '000006': 'jaiz-bank',
  '000021': 'standard-chartered',
  '000027': 'globus-bank',
  '000022': 'suntrust-bank',
  '000026': 'taj-bank',
  '000031': 'premiumtrust-bank',
  '000036': 'optimus-bank',
  '000024': 'rand-merchant-bank',
  '060001': 'coronation-bank',
  '100026': 'carbon',
  '090110': 'vfd',
  '090325': 'sparkle',
  '120003': 'momo-psb',
  '120004': 'smartcash-psb',
  '100022': 'gomoney',
  '090328': 'eyowo',
  '000030': 'parallex-bank',

  GTBINGLA: 'gtbank',
  ABNGNGLA: 'access-bank',
  OPAYNGPC: 'opay',
  ZEIBNGLA: 'zenith-bank',
  FBNINGLA: 'first-bank',
  UNAFNGLA: 'uba',
  MONINGPC: 'moniepoint',
  KUDANGPC: 'kuda',
  FCMBNGLA: 'fcmb',
  FIDTNGLA: 'fidelity-bank',
  NAMENGLA: 'sterling-bank',
  UBNINGLA: 'union-bank',
  SBICNGLX: 'stanbic-ibtc',
  ECOCNGLA: 'ecobank',
  PRDTNGLA: 'polaris-bank',
  PLNINGLA: 'keystone-bank',
  UMPLNGLA: 'providus-bank',
  HBCLNGLA: 'heritage-bank',
  ICITNGLA: 'unity-bank',
  JAIZNGLA: 'jaiz-bank',
  SCBLNGLA: 'standard-chartered',
  GLOUNGLA: 'globus-bank',
  SUTGNGLA: 'suntrust-bank',
  TAJJNGLA: 'taj-bank',
  PTRUNGLA: 'premiumtrust-bank',
  OPTSNGLA: 'optimus-bank',
  FIRNNGLA: 'rand-merchant-bank',
  CMBBNGLA: 'coronation-bank',
  CARBNGPC: 'carbon',
  VFDXNGPC: 'vfd',
  SPARNGPC: 'sparkle',
  MOMONGPC: 'momo-psb',
  SMARNGPC: 'smartcash-psb',
  GOMONGPC: 'gomoney',
  EYOWNGPC: 'eyowo',
  PARANGLA: 'parallex-bank',
};

export function bankLogoKey(code: string): string | null {
  return BANK_LOGO_KEYS[code] ?? null;
}

/**
 * The bank codes the NUBAN check-digit guess uses (banking/nuban.ts), which
 * are CBN codes for deposit money banks, mapped to the NIP codes payouts use.
 */
export const PAYOUT_CODE_BY_NUBAN_CODE: Readonly<Record<string, string>> = {
  '305': '100004',
  '090405': '090405',
  '100033': '100033',
  '058': '000013',
  '044': '000014',
  '057': '000015',
  '033': '000004',
  '011': '000016',
  '090267': '090267',
  '035': '000017',
  '070': '000007',
  '214': '000003',
  '232': '000001',
  '032': '000018',
  '039': '000012',
  '050': '000010',
  '076': '000008',
  '090645': '090645',
};

/**
 * The bank codes the NUBAN check-digit guess uses (banking/nuban.ts), mapped
 * to Paycrest's ids, so a guess can be offered as a payout bank.
 */
export const PAYCREST_BY_NUBAN_CODE: Readonly<Record<string, string>> = {
  '305': 'OPAYNGPC',
  '090405': 'MONINGPC',
  '100033': 'PALMNGPC',
  '058': 'GTBINGLA',
  '044': 'ABNGNGLA',
  '057': 'ZEIBNGLA',
  '033': 'UNAFNGLA',
  '011': 'FBNINGLA',
  '090267': 'KUDANGPC',
  '035': 'WEMANGLA',
  '070': 'FIDTNGLA',
  '214': 'FCMBNGLA',
  '232': 'NAMENGLA',
  '032': 'UBNINGLA',
  '039': 'SBICNGLX',
  '050': 'ECOCNGLA',
  '076': 'PRDTNGLA',
  '090645': 'NOMBNGPC',
};

export type PayoutBank = { code: string; name: string; logoKey: string | null };
