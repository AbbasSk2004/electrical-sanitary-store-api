import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import {
  buildPaginatedResult,
  PaginatedResult,
  paginationSkip,
} from '../common/dto/pagination.dto';
import { PrismaService } from '../prisma/prisma.service';
import { CreateSupplierDto, ListSuppliersQueryDto, UpdateSupplierDto } from './dto/supplier.dto';

const SUPPLIER_SELECT = {
  id: true,
  name: true,
  phone: true,
  address: true,
  notes: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.SupplierSelect;

export interface SupplierResponse {
  id: string;
  name: string;
  phone: string | null;
  address: string | null;
  notes: string | null;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
  /** Number of purchases recorded from this supplier. */
  purchaseCount: number;
}

/**
 * Supplier directory.
 *
 * Intentionally minimal: a name, contact details and a note. There is no accounts
 * payable, no balance and no statement, because every purchase in this shop is
 * paid in cash at the counter. A supplier is a label on a purchase, not a ledger.
 */
@Injectable()
export class SuppliersService {
  constructor(private readonly prisma: PrismaService) {}

  async create(dto: CreateSupplierDto): Promise<SupplierResponse> {
    const supplier = await this.prisma.supplier.create({
      data: {
        name: dto.name,
        phone: dto.phone ?? null,
        address: dto.address ?? null,
        notes: dto.notes ?? null,
        isActive: dto.isActive ?? true,
      },
      select: { ...SUPPLIER_SELECT, _count: { select: { purchases: true } } },
    });

    return this.toResponse(supplier);
  }

  async findAll(query: ListSuppliersQueryDto): Promise<PaginatedResult<SupplierResponse>> {
    const where: Prisma.SupplierWhereInput = {
      ...(query.isActive === undefined ? {} : { isActive: query.isActive }),
      ...(query.search
        ? {
            OR: [{ name: { contains: query.search } }, { phone: { contains: query.search } }],
          }
        : {}),
    };

    const [rows, total] = await this.prisma.$transaction([
      this.prisma.supplier.findMany({
        where,
        select: { ...SUPPLIER_SELECT, _count: { select: { purchases: true } } },
        orderBy: { name: 'asc' },
        skip: paginationSkip(query),
        take: query.pageSize,
      }),
      this.prisma.supplier.count({ where }),
    ]);

    return buildPaginatedResult(
      rows.map((row) => this.toResponse(row)),
      total,
      query,
    );
  }

  /** Compact list for the supplier picker on the purchase form. */
  async findOptions(): Promise<Array<{ id: string; name: string; isActive: boolean }>> {
    return this.prisma.supplier.findMany({
      where: { isActive: true },
      select: { id: true, name: true, isActive: true },
      orderBy: { name: 'asc' },
      take: 500,
    });
  }

  async findOne(id: string): Promise<SupplierResponse> {
    const supplier = await this.prisma.supplier.findUnique({
      where: { id },
      select: { ...SUPPLIER_SELECT, _count: { select: { purchases: true } } },
    });

    if (!supplier) {
      throw new NotFoundException('المورّد غير موجود');
    }

    return this.toResponse(supplier);
  }

  async update(id: string, dto: UpdateSupplierDto): Promise<SupplierResponse> {
    await this.assertExists(id);

    const supplier = await this.prisma.supplier.update({
      where: { id },
      data: {
        ...(dto.name === undefined ? {} : { name: dto.name }),
        ...(dto.phone === undefined ? {} : { phone: dto.phone || null }),
        ...(dto.address === undefined ? {} : { address: dto.address || null }),
        ...(dto.notes === undefined ? {} : { notes: dto.notes || null }),
        ...(dto.isActive === undefined ? {} : { isActive: dto.isActive }),
      },
      select: { ...SUPPLIER_SELECT, _count: { select: { purchases: true } } },
    });

    return this.toResponse(supplier);
  }

  /**
   * Hard-delete only when the supplier has no purchases.
   *
   * A purchase is a financial record and points at its supplier; deleting the
   * supplier would leave the record without an explanation of where the goods
   * came from. Deactivate instead.
   */
  async remove(id: string): Promise<{ deleted: true; id: string }> {
    const supplier = await this.prisma.supplier.findUnique({
      where: { id },
      select: { id: true, name: true, _count: { select: { purchases: true } } },
    });

    if (!supplier) {
      throw new NotFoundException('المورّد غير موجود');
    }

    if (supplier._count.purchases > 0) {
      throw new ConflictException(
        `«${supplier.name}» لديه ${supplier._count.purchases} عملية شراء ولا يمكن حذفه. ` +
          'عطّله بدلاً من ذلك لإخفائه من المشتريات الجديدة.',
      );
    }

    await this.prisma.supplier.delete({ where: { id } });

    return { deleted: true, id };
  }

  private async assertExists(id: string): Promise<void> {
    const supplier = await this.prisma.supplier.findUnique({
      where: { id },
      select: { id: true },
    });

    if (!supplier) {
      throw new NotFoundException('المورّد غير موجود');
    }
  }

  private toResponse(supplier: {
    id: string;
    name: string;
    phone: string | null;
    address: string | null;
    notes: string | null;
    isActive: boolean;
    createdAt: Date;
    updatedAt: Date;
    _count: { purchases: number };
  }): SupplierResponse {
    return {
      id: supplier.id,
      name: supplier.name,
      phone: supplier.phone,
      address: supplier.address,
      notes: supplier.notes,
      isActive: supplier.isActive,
      createdAt: supplier.createdAt,
      updatedAt: supplier.updatedAt,
      purchaseCount: supplier._count.purchases,
    };
  }
}
