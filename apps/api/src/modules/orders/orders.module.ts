import { Module } from "@nestjs/common";
import { InquiriesModule } from "../inquiries/inquiries.module";
import { MeController, OrderLinesController, OrdersController } from "./orders.controller";
import { DocumentsService } from "./documents.service";
import { OrdersService } from "./orders.service";
import { OrderViewService } from "./order-view.service";
import { OrdersListService } from "./orders-list.service";
import { OrderGoodsService } from "./order-goods.service";

@Module({
  imports: [InquiriesModule],
  controllers: [OrdersController, OrderLinesController, MeController],
  providers: [OrdersService, OrderViewService, OrdersListService, OrderGoodsService, DocumentsService],
  exports: [OrdersService, OrdersListService],
})
export class OrdersModule {}
