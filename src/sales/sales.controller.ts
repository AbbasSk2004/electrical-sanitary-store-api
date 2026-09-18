import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';

import { ResponseMessage } from '../common/decorators/response-message.decorator';
import { PaginatedResult } from '../common/dto/pagination.dto';
import { ListSaleReturnsQueryDto, ListSalesQueryDto } from './dto/list-sales-query.dto';
import { CreateSaleDto, CreateSaleReturnDto } from './dto/sale.dto';
import {
  SaleCreationResult,
  SaleDetail,
  SaleListItem,
  SaleReturnDetail,
  SaleReturnSummary,
} from './dto/sale-response.dto';
import { SalesService } from './sales.service';

/**
 * Sales (admin).
 *
 * Cash sales recorded by the owner. Like purchases, sales are append-only: no
 * update and no delete. Correcting one means recording a return, which reverses
 * revenue and cost at the figures that were actually booked and leaves both
 * documents in the history.
 *
 * There is no customer here. The shop's customers order by WhatsApp and pay at
 * the counter; a sale is a record of what left the shelf and for how much.
 */
@ApiTags('Admin · Sales')
@Controller('admin/sales')
export class SalesController {
  constructor(private readonly sales: SalesService) {}

  @Get()
  @ResponseMessage('Sales loaded')
  @ApiOperation({ summary: 'List sales with product and date filters' })
  findAll(@Query() query: ListSalesQueryDto): Promise<PaginatedResult<SaleListItem>> {
    return this.sales.findAll(query);
  }

  // Declared before `:id` so "returns" is not parsed as a sale id.
  @Get('returns')
  @ResponseMessage('Sales returns loaded')
  @ApiOperation({ summary: 'List customer returns' })
  findReturns(
    @Query() query: ListSaleReturnsQueryDto,
  ): Promise<PaginatedResult<SaleReturnSummary>> {
    return this.sales.findReturns(query);
  }

  @Get('returns/:returnId')
  @ResponseMessage('Sales return loaded')
  @ApiOperation({ summary: 'Read one sales return with its lines' })
  findOneReturn(@Param('returnId', ParseUUIDPipe) returnId: string): Promise<SaleReturnDetail> {
    return this.sales.findOneReturn(returnId);
  }

  @Get(':id')
  @ResponseMessage('Sale loaded')
  @ApiOperation({ summary: 'Read one sale with its lines, cost basis and profit' })
  findOne(@Param('id', ParseUUIDPipe) id: string): Promise<SaleDetail> {
    return this.sales.findOne(id);
  }

  @Post()
  @ResponseMessage('Sale recorded successfully')
  @ApiOperation({
    summary: 'Record a cash sale: verifies stock, freezes cost, decreases stock',
  })
  create(@Body() dto: CreateSaleDto): Promise<SaleCreationResult> {
    return this.sales.create(dto);
  }

  @Post(':id/returns')
  @ResponseMessage('Sales return recorded successfully')
  @ApiOperation({ summary: 'Record a customer return: increases stock, reverses revenue and COGS' })
  createReturn(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateSaleReturnDto,
  ): Promise<SaleReturnDetail> {
    return this.sales.createReturn(id, dto);
  }
}
