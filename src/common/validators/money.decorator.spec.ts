import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { MoneyField } from './money.decorator';
import { CountedQuantityField, QuantityField } from './quantity.decorator';

/**
 * Validation is the outermost layer of the money-safety story: if a malformed
 * amount reaches a `Decimal` constructor deep inside a transaction, the failure is
 * far harder to explain. These tests pin down what "a valid amount" means.
 */

class MoneyProbe {
  @MoneyField()
  required!: string;

  @MoneyField({ allowZero: true })
  optional!: string;

  @MoneyField({ allowZero: true, scale: 4 })
  cost!: string;
}

class QuantityProbe {
  @QuantityField()
  quantity!: number;

  @CountedQuantityField()
  counted!: number;
}

/** A payload in which every probe field is valid, so one override is isolated. */
const validMoney = (): Record<string, unknown> => ({
  required: '12.50',
  optional: '0',
  cost: '1.0000',
});

const validQuantity = (): Record<string, unknown> => ({ quantity: 1, counted: 0 });

async function errorMap(instance: object): Promise<Record<string, string[]>> {
  const errors = await validate(instance, { whitelist: true });

  return errors.reduce<Record<string, string[]>>((accumulator, error) => {
    accumulator[error.property] = Object.values(error.constraints ?? {});
    return accumulator;
  }, {});
}

async function errorsFor<T extends object>(
  cls: new () => T,
  payload: Record<string, unknown>,
): Promise<Record<string, string[]>> {
  return errorMap(plainToInstance(cls, payload));
}

describe('money validation', () => {
  it('accepts every well-formed shape', async () => {
    expect(await errorsFor(MoneyProbe, validMoney())).toEqual({});

    // A JSON number is normalised to its decimal string form.
    const numbers = plainToInstance(MoneyProbe, { required: 12.5, optional: 0, cost: 1.2345 });
    expect(numbers.required).toBe('12.5');
    expect(await errorMap(numbers)).toEqual({});

    // Four decimals are allowed on the cost basis.
    expect(await errorsFor(MoneyProbe, { ...validMoney(), cost: '4.3182' })).toEqual({});
  });

  it('rejects a missing required amount', async () => {
    const payload = validMoney();
    delete payload.required;
    expect(await errorsFor(MoneyProbe, payload)).toHaveProperty('required');
  });

  it('rejects an empty required amount', async () => {
    expect(await errorsFor(MoneyProbe, { ...validMoney(), required: '' })).toHaveProperty(
      'required',
    );
  });

  it('rejects zero on a field that must be positive', async () => {
    expect(await errorsFor(MoneyProbe, { ...validMoney(), required: '0' })).toHaveProperty(
      'required',
    );
    expect(await errorsFor(MoneyProbe, { ...validMoney(), required: '0.00' })).toHaveProperty(
      'required',
    );
  });

  it('rejects negative amounts', async () => {
    expect(await errorsFor(MoneyProbe, { ...validMoney(), required: '-1.00' })).toHaveProperty(
      'required',
    );
    expect(await errorsFor(MoneyProbe, { ...validMoney(), optional: '-0.01' })).toHaveProperty(
      'optional',
    );
  });

  it('rejects exponent notation, which would slip past a naive numeric parse', async () => {
    for (const bad of ['1e5', '1E+3', '1e-2']) {
      expect(await errorsFor(MoneyProbe, { ...validMoney(), required: bad })).toHaveProperty(
        'required',
      );
    }
  });

  it('rejects NaN, Infinity and other non-numeric text', async () => {
    for (const bad of ['NaN', 'Infinity', '-Infinity', 'abc', '12,50', '.5', '5.', '1 000']) {
      expect(await errorsFor(MoneyProbe, { ...validMoney(), required: bad })).toHaveProperty(
        'required',
      );
    }
  });

  it('rejects more decimal places than the field allows', async () => {
    expect(await errorsFor(MoneyProbe, { ...validMoney(), required: '1.999' })).toHaveProperty(
      'required',
    );
    expect(await errorsFor(MoneyProbe, { ...validMoney(), cost: '1.23456' })).toHaveProperty(
      'cost',
    );
  });

  it('rejects an amount beyond the column capacity instead of letting MySQL truncate it', async () => {
    expect(
      await errorsFor(MoneyProbe, { ...validMoney(), required: '99999999999.99' }),
    ).toHaveProperty('required');
    expect(
      await errorsFor(MoneyProbe, { ...validMoney(), required: '10000000000.00' }),
    ).toHaveProperty('required');
  });

  it('states the problem in the error message', async () => {
    const errors = await errorsFor(MoneyProbe, { ...validMoney(), required: '-1' });
    expect(errors.required[0]).toMatch(/positive amount/);
  });
});

describe('quantity validation', () => {
  it('accepts whole numbers, as numbers or as strings', async () => {
    expect(await errorsFor(QuantityProbe, validQuantity())).toEqual({});
    expect(await errorsFor(QuantityProbe, { quantity: '3', counted: '10' })).toEqual({});
  });

  it('rejects zero or negative quantities when stock is moving', async () => {
    expect(await errorsFor(QuantityProbe, { ...validQuantity(), quantity: 0 })).toHaveProperty(
      'quantity',
    );
    expect(await errorsFor(QuantityProbe, { ...validQuantity(), quantity: -1 })).toHaveProperty(
      'quantity',
    );
  });

  it('rejects fractional quantities', async () => {
    expect(await errorsFor(QuantityProbe, { ...validQuantity(), quantity: 2.5 })).toHaveProperty(
      'quantity',
    );
    expect(await errorsFor(QuantityProbe, { ...validQuantity(), quantity: '2.5' })).toHaveProperty(
      'quantity',
    );
  });

  it('rejects non-numeric quantities rather than coercing them', async () => {
    for (const bad of ['many', 'NaN', 'Infinity', '', {}]) {
      expect(await errorsFor(QuantityProbe, { ...validQuantity(), quantity: bad })).toHaveProperty(
        'quantity',
      );
    }
  });

  it('allows a counted quantity of zero, which means an empty shelf', async () => {
    expect(await errorsFor(QuantityProbe, { quantity: 1, counted: 0 })).toEqual({});
  });

  it('rejects a negative counted quantity, which is not something you can count', async () => {
    expect(await errorsFor(QuantityProbe, { ...validQuantity(), counted: -1 })).toHaveProperty(
      'counted',
    );
  });
});
