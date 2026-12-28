import { t as translate } from "../../i18n";

/** What to say after a log download that left out `gone` older lines. */
export const downloadDoneText = (gone: number): string =>
  gone > 0
    ? translate("dashboard.logs.downloadDoneCut", { count: gone })
    : translate("dashboard.logs.downloadDone");
