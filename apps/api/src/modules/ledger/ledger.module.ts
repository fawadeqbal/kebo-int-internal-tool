import { Module } from "@nestjs/common";
import { LedgerService } from "./ledger.service";
import { LedgerDocumentsService } from "./ledger-documents.service";
import { LedgerStatementsService } from "./statements.service";
import { LedgerController } from "./ledger.controller";

/** The ledger's reading side and its jobs (the worker's nightly run, the API's start, the CLI). */
@Module({ providers: [LedgerService, LedgerDocumentsService], exports: [LedgerService] })
export class LedgerJobsModule {}

@Module({ imports: [LedgerJobsModule], controllers: [LedgerController], providers: [LedgerStatementsService] })
export class LedgerModule {}
