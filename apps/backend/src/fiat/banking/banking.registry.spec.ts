import { ConfigService } from '@nestjs/config';
import { BankingRegistry } from './banking.registry';
import { PagaProvider } from './paga.provider';
function fixtureConfig(values: Record<string, string>) {
  return new ConfigService({
    PAGA_SANDBOX_PUBLIC_KEY: '',
    PAGA_SANDBOX_SECRET_KEY: '',
    PAGA_SANDBOX_HASH_KEY: '',
    NOMBA_SANDBOX_CLIENT_ID: '',
    NOMBA_SANDBOX_CLIENT_SECRET: '',
    NOMBA_SANDBOX_ACCOUNT_ID: '',
    BITNOB_SANDBOX_CLIENT_ID: '',
    BITNOB_SANDBOX_CLIENT_SECRET: '',
    ...values,
  });
}
describe('banking adapter selection', () => {
  it('does not advertise a conversion just because a bank provider exists', () => {
    const registry = new BankingRegistry(
      fixtureConfig({ NODE_ENV: 'test', FIAT_BANKING_PROVIDERS: 'nomba' }),
    );
    expect(registry.get('nomba').name).toBe('nomba');
    expect(registry.capabilities()).toEqual([
      {
        provider: 'nomba',
        environment: 'sandbox',
        authentication: 'anonymous',
        collection: true,
        bankPayout: true,
        conversion: false,
        productionExecution: false,
      },
    ]);
  });
  it('does not provision consumer accounts through anonymous Nomba fixtures', () => {
    const registry = new BankingRegistry(
      fixtureConfig({ NODE_ENV: 'test', FIAT_BANKING_PROVIDERS: 'nomba' }),
    );
    expect(registry.accountProvisioningReady('nomba')).toBe(false);
    expect(registry.usdValuationReader()).toBeNull();
    expect(registry.balanceReader('nomba')).toBeNull();
    expect(registry.accountReader('nomba')).toBeNull();
  });
  it('requires a complete Nomba credential set without silently falling back to anonymous mode', () => {
    const registry = new BankingRegistry(
      fixtureConfig({
        NODE_ENV: 'test',
        FIAT_BANKING_PROVIDERS: 'nomba',
        NOMBA_SANDBOX_CLIENT_ID: 'fixture-client',
      }),
    );
    expect(registry.capabilities()).toEqual([]);
    expect(registry.accountProvisioningReady('nomba')).toBe(false);
    expect(registry.usdValuationReader()).toBeNull();
    expect(registry.balanceReader('nomba')).toBeNull();
    expect(registry.accountReader('nomba')).toBeNull();
  });
  it('configures authenticated sandbox providers lazily and never advertises real settlement', () => {
    const registry = new BankingRegistry(
      fixtureConfig({
        NODE_ENV: 'test',
        FIAT_BANKING_PROVIDERS: 'nomba,paga',
        NOMBA_SANDBOX_CLIENT_ID: 'fixture-client',
        NOMBA_SANDBOX_CLIENT_SECRET: 'fixture-secret',
        NOMBA_SANDBOX_ACCOUNT_ID: 'fixture-account',
        PAGA_SANDBOX_PUBLIC_KEY: 'fixture-public',
        PAGA_SANDBOX_SECRET_KEY: 'fixture-secret',
        PAGA_SANDBOX_HASH_KEY: 'fixture-hash',
      }),
    );
    expect(registry.accountProvisioningReady('nomba')).toBe(true);
    expect(registry.accountProvisioningReady('paga')).toBe(true);
    expect(registry.balanceReader('paga')).toBe(registry.get('paga'));
    expect(registry.accountReader('paga')).not.toBeNull();
    expect(registry.usdValuationReader()).toBe(registry.get('nomba'));
    expect(registry.balanceReader('nomba')).toBeNull();
    expect(registry.accountReader('nomba')).toBe(registry.get('nomba'));
    expect(registry.capabilities()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          provider: 'nomba',
          authentication: 'authenticated',
          productionExecution: false,
          conversion: false,
        }),
        expect.objectContaining({
          provider: 'paga',
          authentication: 'authenticated',
          productionExecution: false,
        }),
      ]),
    );
  });
  it('maps authenticated Paga account requery without treating its balance as a credit', async () => {
    const registry = new BankingRegistry(
      fixtureConfig({
        NODE_ENV: 'test',
        FIAT_BANKING_PROVIDERS: 'paga',
        PAGA_SANDBOX_PUBLIC_KEY: 'fixture-public',
        PAGA_SANDBOX_SECRET_KEY: 'fixture-secret',
        PAGA_SANDBOX_HASH_KEY: 'fixture-hash',
      }),
    );
    const provider = registry.get('paga') as PagaProvider;
    const retrieve = jest.spyOn(provider, 'retrieveAccount').mockResolvedValue({
      accountReference: 'xna-owned-reference',
      accountNumber: '0123456789',
      accountName: 'Test Person',
      balanceMinor: '15000',
    });
    expect(
      await registry
        .accountReader('paga')!
        .retrieveAccount('xna-owned-reference', 'request-reference'),
    ).toEqual({
      provider: 'paga',
      reference: 'xna-owned-reference',
      accountNumber: '0123456789',
      accountName: 'Test Person',
      bankName: 'Paga',
      currency: 'NGN',
      custody: 'pooled',
    });
    expect(retrieve).toHaveBeenCalledWith(
      'xna-owned-reference',
      'request-reference',
    );
  });
  it('requires complete Paga test credentials', () => {
    const registry = new BankingRegistry(
      fixtureConfig({
        NODE_ENV: 'test',
        FIAT_BANKING_PROVIDERS: 'paga',
        PAGA_SANDBOX_PUBLIC_KEY: 'fixture',
      }),
    );
    expect(registry.capabilities()).toEqual([]);
    expect(() => registry.get('paga')).toThrow('BANK_PROVIDER_UNAVAILABLE');
  });
  it('cannot enable production execution with configuration', () => {
    const registry = new BankingRegistry(
      fixtureConfig({
        NODE_ENV: 'production',
        FIAT_BANKING_PROVIDERS: 'nomba,paga',
      }),
    );
    expect(registry.capabilities()).toEqual([]);
  });
  it('offers Bitnob for accounts and conversion, with no bank payouts yet', () => {
    const registry = new BankingRegistry(
      fixtureConfig({
        NODE_ENV: 'test',
        FIAT_BANKING_PROVIDERS: 'bitnob',
        BITNOB_SANDBOX_CLIENT_ID: 'fixture-client',
        BITNOB_SANDBOX_CLIENT_SECRET: 'fixture-secret',
      }),
    );
    expect(registry.accountProvisioningReady('bitnob')).toBe(true);
    expect(registry.accountProvider('bitnob')).toBe(registry.bitnob());
    expect(registry.accountProvider('bitnob').idempotentCreate).toBe(true);
    expect(registry.capabilities()).toEqual([
      {
        provider: 'bitnob',
        environment: 'sandbox',
        authentication: 'authenticated',
        collection: true,
        bankPayout: false,
        conversion: true,
        productionExecution: false,
      },
    ]);
    // Deposits land in the company balance, so there is no per-Consumer
    // balance to read and nothing here may stand in for one.
    expect(registry.balanceReader('bitnob')).toBeNull();
    expect(registry.accountReader('bitnob')).toBeNull();
    expect(registry.payoutProvider()).toBeNull();
    expect(() => registry.get('bitnob')).toThrow('BANK_PROVIDER_UNAVAILABLE');
  });
  it('leaves Bitnob out without both credentials, and always in production', () => {
    const partial = new BankingRegistry(
      fixtureConfig({
        NODE_ENV: 'test',
        FIAT_BANKING_PROVIDERS: 'bitnob',
        BITNOB_SANDBOX_CLIENT_ID: 'fixture-client',
      }),
    );
    expect(partial.accountProvisioningReady('bitnob')).toBe(false);
    expect(partial.bitnob()).toBeNull();
    expect(() => partial.accountProvider('bitnob')).toThrow(
      'BANK_PROVIDER_UNAVAILABLE',
    );
    const production = new BankingRegistry(
      fixtureConfig({
        NODE_ENV: 'production',
        FIAT_BANKING_PROVIDERS: 'bitnob',
        BITNOB_SANDBOX_CLIENT_ID: 'fixture-client',
        BITNOB_SANDBOX_CLIENT_SECRET: 'fixture-secret',
      }),
    );
    expect(production.accountProvisioningReady('bitnob')).toBe(false);
    expect(production.capabilities()).toEqual([]);
  });
  it('still opens Nomba and Paga accounts through the same door', () => {
    const registry = new BankingRegistry(
      fixtureConfig({ NODE_ENV: 'test', FIAT_BANKING_PROVIDERS: 'nomba' }),
    );
    expect(registry.accountProvider('nomba')).toBe(registry.get('nomba'));
    expect(registry.accountProvider('nomba').idempotentCreate).toBeUndefined();
  });
});
