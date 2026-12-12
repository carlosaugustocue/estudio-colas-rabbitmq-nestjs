import { Module } from '@nestjs/common';
import { BookAvailability } from './book-availability.js';
import { AdminBooksController, BooksController } from './books.controller.js';
import { InventoryController } from './inventory.controller.js';

@Module({
  controllers: [BooksController, AdminBooksController, InventoryController],
  providers: [BookAvailability],
})
export class CatalogGatewayModule {}
