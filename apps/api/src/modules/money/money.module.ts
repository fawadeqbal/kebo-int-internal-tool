import {
  Module,
} from "@nestjs/common";
import { OrdersModule } from "../orders/orders.module";
import { FactsModule } from "../insights/facts/facts.module";
import { BillingModule } from "../billing/billing.module";
import { TreasuryModule } from "../treasury/treasury.module";
import { MoneyService } from "./money.service";
import { OrderMoneyService } from "./order-money.service";
import { ProfitAndLossService } from "./profit-and-loss.service";
import { CostsService } from "./costs.service";
import { AccountsService } from "./accounts.service";
import { LeaksService } from "./leaks.service";
import { MoneyController } from "./money.controller";
import { ShipmentCosts } from "./shipment-costs.service";

@Module({ imports: [OrdersModule, FactsModule, BillingModule, TreasuryModule], controllers: [MoneyController], providers: [MoneyService, OrderMoneyService, ProfitAndLossService, CostsService, AccountsService, LeaksService, ShipmentCosts], exports: [MoneyService, OrderMoneyService, CostsService, AccountsService, LeaksService, ShipmentCosts] })
export class MoneyModule {}
