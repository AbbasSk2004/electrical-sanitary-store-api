import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';

import { ResponseMessage } from '../common/decorators/response-message.decorator';
import { PaginatedResult } from '../common/dto/pagination.dto';
import { CreateSupplierDto, ListSuppliersQueryDto, UpdateSupplierDto } from './dto/supplier.dto';
import { SupplierResponse, SuppliersService } from './suppliers.service';

@ApiTags('Admin · Suppliers')
@Controller('admin/suppliers')
export class SuppliersController {
  constructor(private readonly suppliers: SuppliersService) {}

  @Get()
  @ResponseMessage('Suppliers loaded')
  @ApiOperation({ summary: 'List suppliers with search and pagination' })
  findAll(@Query() query: ListSuppliersQueryDto): Promise<PaginatedResult<SupplierResponse>> {
    return this.suppliers.findAll(query);
  }

  // Declared before `:id` so "options" is not parsed as a supplier id.
  @Get('options')
  @ResponseMessage('Supplier options loaded')
  @ApiOperation({ summary: 'Compact active supplier list for select inputs' })
  findOptions(): Promise<Array<{ id: string; name: string; isActive: boolean }>> {
    return this.suppliers.findOptions();
  }

  @Get(':id')
  @ResponseMessage('Supplier loaded')
  @ApiOperation({ summary: 'Read one supplier' })
  findOne(@Param('id', ParseUUIDPipe) id: string): Promise<SupplierResponse> {
    return this.suppliers.findOne(id);
  }

  @Post()
  @ResponseMessage('Supplier created successfully')
  @ApiOperation({ summary: 'Create a supplier' })
  create(@Body() dto: CreateSupplierDto): Promise<SupplierResponse> {
    return this.suppliers.create(dto);
  }

  @Patch(':id')
  @ResponseMessage('Supplier updated successfully')
  @ApiOperation({ summary: 'Update a supplier' })
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateSupplierDto,
  ): Promise<SupplierResponse> {
    return this.suppliers.update(id, dto);
  }

  @Delete(':id')
  @ResponseMessage('Supplier deleted successfully')
  @ApiOperation({ summary: 'Delete a supplier that has no purchases' })
  remove(@Param('id', ParseUUIDPipe) id: string): Promise<{ deleted: true; id: string }> {
    return this.suppliers.remove(id);
  }
}
