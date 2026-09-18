import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';

import { ResponseMessage } from '../common/decorators/response-message.decorator';
import { PaginatedResult } from '../common/dto/pagination.dto';
import { CreateAdjustmentDto } from './dto/create-adjustment.dto';
import {
  AdjustmentResult,
  InventorySummary,
  StockMovementItem,
  StockOverviewItem,
} from './dto/inventory-response.dto';
import { ListMovementsQueryDto } from './dto/list-movements-query.dto';
import { ListStockQueryDto } from './dto/list-stock-query.dto';
import { InventoryService } from './inventory.service';

/**
 * Inventory (admin).
 *
 * Read endpoints plus exactly one write endpoint — a stock adjustment. Stock also
 * changes as a side effect of purchases, sales and returns, but those changes
 * belong to the document that caused them, not to this controller.
 */
@ApiTags('Admin · Inventory')
@Controller('admin/inventory')
export class InventoryController {
  constructor(private readonly inventory: InventoryService) {}

  @Get()
  @ResponseMessage('Stock levels loaded')
  @ApiOperation({ summary: 'Current stock levels with search, status filter and pagination' })
  getStockOverview(@Query() query: ListStockQueryDto): Promise<PaginatedResult<StockOverviewItem>> {
    return this.inventory.getStockOverview(query);
  }

  @Get('summary')
  @ResponseMessage('Inventory summary loaded')
  @ApiOperation({
    summary: 'Totals: products, units, inventory value at cost, low and out of stock',
  })
  getSummary(): Promise<InventorySummary> {
    return this.inventory.getSummary();
  }

  @Get('movements')
  @ResponseMessage('Stock movements loaded')
  @ApiOperation({ summary: 'Stock movement history, filterable by product, type and date' })
  getMovements(@Query() query: ListMovementsQueryDto): Promise<PaginatedResult<StockMovementItem>> {
    return this.inventory.getMovements(query);
  }

  // Declared before `:productId` so "adjustments" is not read as a product id.
  @Post('adjustments')
  @ResponseMessage('Stock adjusted successfully')
  @ApiOperation({ summary: 'Record a physical count and adjust stock to match it' })
  createAdjustment(@Body() dto: CreateAdjustmentDto): Promise<AdjustmentResult> {
    return this.inventory.createAdjustment(dto);
  }

  @Get(':productId')
  @ResponseMessage('Stock item loaded')
  @ApiOperation({ summary: 'Stock position for one product' })
  getStockItem(@Param('productId', ParseUUIDPipe) productId: string): Promise<StockOverviewItem> {
    return this.inventory.getStockItem(productId);
  }
}
