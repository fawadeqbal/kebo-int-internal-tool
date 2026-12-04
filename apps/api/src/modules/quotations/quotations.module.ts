import { Module } from "@nestjs/common";
import { InquiriesModule } from "../inquiries/inquiries.module";
import { OrdersModule } from "../orders/orders.module";
import { QuotationsService } from "./quotations.service";
import { QuotationSendingService } from "./quotation-sending.service";
import { QuotationsController } from "./quotations.controller";

@Module({
  imports: [InquiriesModule, OrdersModule],
  controllers: [QuotationsController],
  providers: [QuotationsService, QuotationSendingService],
  exports: [QuotationsService],
})
export class QuotationsModule {}
