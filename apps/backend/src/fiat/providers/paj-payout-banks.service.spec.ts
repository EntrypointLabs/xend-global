import { PajPayoutBanksService } from './paj-payout-banks.service';
import {
  PajRequestError,
  type PajClient,
} from '../../settlement/providers/paj/paj.client';
import { nubanCheckDigit } from '../banking/nuban';
import { payoutNarration } from './payout-narration';

const errorCode = (code: string): unknown => {
  const response: unknown = expect.objectContaining({ code });
  return expect.objectContaining({ response });
};

describe('PajPayoutBanksService.list', () => {
  it('sorts by name and names the bundled logo for banks that have one', async () => {
    const paj = {
      getBanks: jest.fn().mockResolvedValue([
        { code: '000015', name: 'Zenith bank PLC' },
        { code: '999999', name: 'A New Bank ' },
        { code: '000013', name: 'Guaranty Trust Bank' },
      ]),
    } as unknown as PajClient;

    const { banks } = await new PajPayoutBanksService(paj).list();

    expect(banks).toEqual([
      { code: '999999', name: 'A New Bank', logoKey: null },
      { code: '000013', name: 'Guaranty Trust Bank', logoKey: 'gtbank' },
      { code: '000015', name: 'Zenith bank PLC', logoKey: 'zenith-bank' },
    ]);
  });
});

describe('PajPayoutBanksService.candidates', () => {
  it('offers the banks whose NUBAN check digit fits the number, under their payout codes', async () => {
    const serial = '012345678';
    const gtbank = `${serial}${nubanCheckDigit('000058', serial)}`;
    const paj = {
      getBanks: jest.fn().mockResolvedValue([
        { code: '000013', name: 'Guaranty Trust Bank' },
        { code: '999999', name: 'Unlisted Bank' },
      ]),
    } as unknown as PajClient;

    const { banks } = await new PajPayoutBanksService(paj).candidates(gtbank);

    expect(banks.map((bank) => bank.code)).toContain('000013');
    expect(banks.map((bank) => bank.code)).not.toContain('999999');
  });
});

describe('PajPayoutBanksService.lookup', () => {
  it('names the holder the bank returned', async () => {
    const paj = {
      registerBankAccount: jest.fn().mockResolvedValue({
        id: 'acct-1',
        accountName: 'ADA OBI',
        accountNumber: '0123456789',
        bank: 'Guaranty Trust Bank',
        address: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
      }),
    } as unknown as PajClient;

    await expect(
      new PajPayoutBanksService(paj).lookup('000013', '0123456789'),
    ).resolves.toEqual({ accountName: 'ADA OBI' });
  });

  it('reads a refused account as not found, and an outage as unavailable', async () => {
    const registerBankAccount = jest
      .fn()
      .mockRejectedValueOnce(new PajRequestError(400, 'account not found'))
      .mockRejectedValueOnce(new PajRequestError(502, 'bad gateway'));
    const service = new PajPayoutBanksService({
      registerBankAccount,
    } as unknown as PajClient);

    await expect(service.lookup('000013', '0123456789')).rejects.toEqual(
      errorCode('ACCOUNT_NOT_FOUND'),
    );
    await expect(service.lookup('000013', '0123456789')).rejects.toEqual(
      errorCode('ROUTE_UNAVAILABLE'),
    );
  });
});

describe('payoutNarration', () => {
  it('keeps a plain note and trims it to bank length', () => {
    expect(payoutNarration('  Rent for   May 🏠 ')).toBe('Rent for May');
    expect(payoutNarration('x'.repeat(80))).toHaveLength(60);
  });

  it('falls back when the sender left no note', () => {
    expect(payoutNarration(undefined)).toBe('Prydd transfer');
    expect(payoutNarration('🎉')).toBe('Prydd transfer');
  });
});
