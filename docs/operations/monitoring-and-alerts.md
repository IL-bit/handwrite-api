# Monitoring, alerts and capacity

Use Railway structured logs and CPU/memory/network metrics first. Poll `/health/live` and `/health/ready` from an external uptime service; Railway's deploy healthcheck is not continuous monitoring. No application metrics exporter is implemented yet, so production go-live remains blocked until the following signals are collected and alerts tested without personal/high-cardinality labels.

| Signal/alert                         | Initial condition to validate in staging       | Severity/owner    | Action                                      |
| ------------------------------------ | ---------------------------------------------- | ----------------- | ------------------------------------------- |
| readiness unavailable                | 2 consecutive failures/2 min                   | critical/owner    | incident response, DB/S3 status             |
| PostgreSQL unavailable/pool pressure | any outage; sustained saturation               | critical/owner    | stop deploy/jobs, database runbook          |
| failed or old durable job/outbox     | oldest critical job > owner SLO                | high/operator     | inspect retry/error code, do not edit rows  |
| storage/renderer/compiler errors     | repeated failure in 5 min                      | high/operator     | disable upload/compiler, preserve input     |
| payment under review                 | older than owner review SLO                    | high/owner        | manual review; never auto-confirm           |
| archive deletion failure             | after due time + retry window                  | medium/operator   | exact-key retry after reconciliation        |
| agent offline with assignment        | heartbeat exceeds configured offline threshold | critical/operator | local stop, reconciliation required         |
| GRBL alarm/unknown result            | first event                                    | critical/operator | emergency abort and plotter runbook         |
| authentication failures              | sustained spike                                | high/owner        | revoke/rotate credential, rate-limit source |
| temp/disk/cache pressure             | >80% warning, >90% critical                    | high/operator     | stop new jobs, safe cleanup only            |
| backup restore overdue               | no successful drill in owner interval          | high/owner        | schedule isolated restore drill             |

Owner must set SLOs after load tests: availability, Telegram latency, max analysis/compiler/archive job age, payment review time, heartbeat detection, RPO and RTO. Record CPU, memory, DB connections, temp disk, storage bandwidth and job latency for representative DOCX/archive workloads. Do not load-test physical motion.

The admin action `Состояние системы` lists terminal document, payment, compilation, handwriting, archive, delivery, Telegram notification and outbox failures. Retry is available only through the shown allowlisted action, requires confirmation, rechecks terminal state server-side and writes `OPERATIONAL_JOB_RETRIED` to the admin audit log. Do not reset attempts or locks with ad-hoc SQL.
