import type { ConfigService } from '@nestjs/config';
import { BankSendRouting } from './bank-send-routing.service';
import type { PajPayoutBanksService } from './providers/paj-payout-banks.service';
import type { PaycrestPayoutBanksService } from './providers/paycrest/paycrest-payout-banks.service';

const paj = { name: 'paj' } as unknown as PajPayoutBanksService;
const paycrest = { name: 'paycrest' } as unknown as PaycrestPayoutBanksService;

function routing(testers: string | undefined) {
  const config = {
    get: () => testers,
  } as unknown as ConfigService;
  return new BankSendRouting(config, paj, paycrest);
}

describe('BankSendRouting', () => {
  it('sends listed testers through PAJ, banks and route alike', () => {
    const r = routing(' user-a , user-b');
    expect(r.route('user-b')).toEqual({ routeId: 'paj:usdc-ngn' });
    expect(r.banks('user-b')).toBe(paj);
  });

  it('keeps everyone else on Paycrest', () => {
    const r = routing('user-a');
    expect(r.route('user-z')).toEqual({ routeId: 'paycrest:usdc-ngn' });
    expect(r.banks('user-z')).toBe(paycrest);
    expect(routing(undefined).route('user-a').routeId).toBe(
      'paycrest:usdc-ngn',
    );
  });

  it('opens PAJ to everyone with a star', () => {
    expect(routing('*').route('anyone').routeId).toBe('paj:usdc-ngn');
  });

  it('refuses a PAJ send quote from someone not on the list', () => {
    const r = routing('user-a');
    expect(() => r.assertRouteOpen('user-z', 'paj:usdc-ngn')).toThrow(
      'This transfer route is unavailable.',
    );
    expect(() => r.assertRouteOpen('user-a', 'paj:usdc-ngn')).not.toThrow();
    expect(() => r.assertRouteOpen('user-z', 'paj:ngn-usdc')).not.toThrow();
    expect(() =>
      r.assertRouteOpen('user-z', 'paycrest:usdc-ngn'),
    ).not.toThrow();
  });
});
