import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';

import { ResponseMessage } from '../common/decorators/response-message.decorator';
import { PaginatedResult } from '../common/dto/pagination.dto';
import { ListPurchaseReturnsQueryDto, ListPurchasesQueryDto } from './dto/list-purchases-query.dto';
import { CreatePurchaseDto, CreatePurchaseReturnDto } from './dto/purchase.dto';
import {
  PurchaseCreationResult,
  PurchaseDetail,
  PurchaseListItem,
  PurchaseReturnDetail,
  PurchaseReturnSummary,
} from './dto/purchase-response.dto';
import { PurchasesService } from './purchases.service';

/**
 * Purchasing (admin).
 *
 * Purchases are append-only: there is no update and no delete. A purchase is a
 * cash payment that already happened, and rewriting it would silently change the
 * weighted average cost of everything bought afterwards. A mistake is corrected
 * by returning goods to the supplier, which leaves both documents visible.
 */
@ApiTags('Admin · Purchases')
@Controller('admin/purchases')
export class PurchasesController {
  constructor(private readonly purchases: PurchasesService) {}

  @Get()
  @ResponseMessage('Purchases loaded')
  @ApiOperation({ summary: 'List purchases with supplier, product and date filters' })
  findAll(@Query() query: ListPurchasesQueryDto): Promise<PaginatedResult<PurchaseListItem>> {
    return this.purchases.findAll(query);
  }

  // Declared before `:id` so "returns" is not parsed as a purchase id.
  @Get('returns')
  @ResponseMessage('Purchase returns loaded')
  @ApiOperation({ summary: 'List goods returned to suppliers' })
  findReturns(
    @Query() query: ListPurchaseReturnsQueryDto,
  ): Promise<PaginatedResult<PurchaseReturnSummary>> {
    return this.purchases.findReturns(query);
  }

  @Get('returns/:returnId')
  @ResponseMessage('Purchase return loaded')
  @ApiOperation({ summary: 'Read one purchase return with its lines' })
  findOneReturn(@Param('returnId', ParseUUIDPipe) returnId: string): Promise<PurchaseReturnDetail> {
    return this.purchases.findOneReturn(returnId);
  }

  @Get(':id')
  @ResponseMessage('Purchase loaded')
  @ApiOperation({ summary: 'Read one purchase with its lines and returns' })
  findOne(@Param('id', ParseUUIDPipe) id: string): Promise<PurchaseDetail> {
    return this.purchases.findOne(id);
  }

  @Post()
  @ResponseMessage('Purchase recorded successfully')
  @ApiOperation({
    summary: 'Record a purchase: increases stock and recalculates weighted average cost',
  })
  create(@Body() dto: CreatePurchaseDto): Promise<PurchaseCreationResult> {
    return this.purchases.create(dto);
  }

  @Post(':id/returns')
  @ResponseMessage('Purchase return recorded successfully')
  @ApiOperation({ summary: 'Return goods to the supplier: decreases stock' })
  createReturn(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreatePurchaseReturnDto,
  ): Promise<PurchaseReturnDetail> {
    return this.purchases.createReturn(id, dto);
  }
}
