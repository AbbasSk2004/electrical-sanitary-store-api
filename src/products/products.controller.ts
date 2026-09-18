import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';

import { ResponseMessage } from '../common/decorators/response-message.decorator';
import { PaginatedResult } from '../common/dto/pagination.dto';
import {
  AddProductImageDto,
  CreateProductDto,
  ReorderProductImagesDto,
  ReplaceProductImageDto,
  UpdateProductDto,
  UpdateProductImageDto,
} from './dto/product.dto';
import { ListProductsQueryDto, ProductOptionsQueryDto } from './dto/list-products-query.dto';
import {
  ProductDetail,
  ProductImageItem,
  ProductListItem,
  ProductOption,
} from './dto/product-response.dto';
import { ProductsService } from './products.service';

@ApiTags('Admin · Products')
@Controller('admin/products')
export class ProductsController {
  constructor(private readonly products: ProductsService) {}

  @Get()
  @ResponseMessage('Products loaded')
  @ApiOperation({ summary: 'List products with search, filters, sorting and pagination' })
  findAll(@Query() query: ListProductsQueryDto): Promise<PaginatedResult<ProductListItem>> {
    return this.products.findAll(query);
  }

  // Declared before `:id` so "options" is not parsed as a product id.
  @Get('options')
  @ResponseMessage('Product options loaded')
  @ApiOperation({ summary: 'Compact product list for sale and purchase line pickers' })
  findOptions(@Query() query: ProductOptionsQueryDto): Promise<ProductOption[]> {
    return this.products.findOptions(query);
  }

  @Get(':id')
  @ResponseMessage('Product loaded')
  @ApiOperation({ summary: 'Read one product with its images' })
  findOne(@Param('id', ParseUUIDPipe) id: string): Promise<ProductDetail> {
    return this.products.findOne(id);
  }

  @Post()
  @ResponseMessage('Product created successfully')
  @ApiOperation({ summary: 'Create a product, optionally with opening stock' })
  create(@Body() dto: CreateProductDto): Promise<ProductDetail> {
    return this.products.create(dto);
  }

  @Patch(':id')
  @ResponseMessage('Product updated successfully')
  @ApiOperation({ summary: 'Update a product (does not change stock)' })
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateProductDto,
  ): Promise<ProductDetail> {
    return this.products.update(id, dto);
  }

  @Delete(':id')
  @ResponseMessage('Product deleted successfully')
  @ApiOperation({ summary: 'Delete a product that has no purchase, sale or return history' })
  remove(@Param('id', ParseUUIDPipe) id: string): Promise<{ deleted: true; id: string }> {
    return this.products.remove(id);
  }

  @Post(':id/images')
  @ResponseMessage('Image added successfully')
  @ApiOperation({ summary: 'Attach an image (URL returned by the upload endpoint, or any URL)' })
  addImage(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AddProductImageDto,
  ): Promise<ProductImageItem> {
    return this.products.addImage(id, dto);
  }

  // PUT, not PATCH: the body is the complete new order of every image.
  @Put(':id/images/order')
  @ResponseMessage('Image order saved')
  @ApiOperation({ summary: 'Replace the display order of all product images' })
  reorderImages(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReorderProductImagesDto,
  ): Promise<ProductImageItem[]> {
    return this.products.reorderImages(id, dto);
  }

  @Patch(':id/images/:imageId')
  @ResponseMessage('Image updated successfully')
  @ApiOperation({ summary: 'Set an image as primary or change its order' })
  updateImage(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('imageId', ParseUUIDPipe) imageId: string,
    @Body() dto: UpdateProductImageDto,
  ): Promise<ProductImageItem> {
    return this.products.updateImage(id, imageId, dto);
  }

  // PUT, not PATCH: the image's file is replaced wholesale, keeping its slot.
  @Put(':id/images/:imageId')
  @ResponseMessage('Image replaced successfully')
  @ApiOperation({ summary: 'Replace an image file, deleting the superseded stored asset' })
  replaceImage(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('imageId', ParseUUIDPipe) imageId: string,
    @Body() dto: ReplaceProductImageDto,
  ): Promise<ProductImageItem> {
    return this.products.replaceImage(id, imageId, dto);
  }

  @Delete(':id/images/:imageId')
  @ResponseMessage('Image deleted successfully')
  @ApiOperation({ summary: 'Remove an image and its stored asset' })
  removeImage(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('imageId', ParseUUIDPipe) imageId: string,
  ): Promise<{ deleted: true; id: string }> {
    return this.products.removeImage(id, imageId);
  }
}
