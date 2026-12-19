//! Bounded, typed parsing of the fixed Linux monitoring protocol.
use crate::session::Result;
use serde::Serialize;
use std::collections::HashSet;

pub const BASE_LIMIT: usize = 96 * 1024;
pub const DETAIL_LIMIT: usize = 256 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Quality {
    Ok,
    Partial,
    Unavailable,
}

#[derive(Clone, Debug, Serialize)]
pub struct Rows<T> {
    pub quality: Quality,
    pub rows: Vec<T>,
}

struct Collector<T> {
    rows: Vec<T>,
    keys: HashSet<String>,
    quality: Option<Quality>,
    malformed: bool,
    limit: usize,
}

impl<T> Collector<T> {
    fn new(limit: usize) -> Self {
        Self {
            rows: Vec::new(),
            keys: HashSet::new(),
            quality: None,
            malformed: false,
            limit,
        }
    }

    fn row(&mut self, value: Option<T>, key: impl FnOnce(&T) -> String) {
        let Some(value) = value else {
            self.malformed = true;
            return;
        };
        if self.rows.len() >= self.limit || !self.keys.insert(key(&value)) {
            self.malformed = true;
            return;
        }
        self.rows.push(value);
    }

    fn status(&mut self, value: &str) {
        if self.quality.is_some() {
            self.malformed = true;
            return;
        }
        self.quality = match value {
            "ok" => Some(Quality::Ok),
            "partial" => Some(Quality::Partial),
            "unavailable" => Some(Quality::Unavailable),
            _ => {
                self.malformed = true;
                None
            }
        };
    }

    fn finish(self) -> Rows<T> {
        let quality = match (self.quality, self.malformed, self.rows.is_empty()) {
            (Some(Quality::Ok), false, _) => Quality::Ok,
            (Some(Quality::Unavailable) | None, _, true) => Quality::Unavailable,
            _ => Quality::Partial,
        };
        Rows {
            quality,
            rows: self.rows,
        }
    }
}

fn protocol<'a>(data: &'a str, header: &str, limit: usize) -> Result<Vec<&'a str>> {
    if data.len() > limit {
        return Err("limit".into());
    }
    let mut lines = data.lines();
    if !lines.any(|line| line == header) {
        return Err("unsupported".into());
    }
    let mut body = Vec::new();
    for line in lines {
        if line == "end" {
            return Ok(body);
        }
        if line == header {
            return Err("unsupported".into());
        }
        body.push(line);
    }
    Err("incomplete".into())
}

fn number<T: std::str::FromStr>(value: &str) -> Option<T> {
    value.parse().ok()
}

fn decimal(value: &str, max: f64) -> Option<f64> {
    let value: f64 = number(value)?;
    (value.is_finite() && (0.0..=max).contains(&value)).then_some(value)
}

fn text(value: &str, max: usize) -> Option<String> {
    let value = value.trim();
    (!value.is_empty() && value.chars().count() <= max && !value.chars().any(char::is_control))
        .then(|| value.to_owned())
}

fn once<T>(slot: &mut Option<T>, value: Option<T>) -> Result<()> {
    if slot.is_some() || value.is_none() {
        return Err("unsupported".into());
    }
    *slot = value;
    Ok(())
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Counter {
    pub name: String,
    pub input_bytes: u64,
    pub output_bytes: u64,
}

fn counter(name: &str, input: &str, output: &str, scale: u64) -> Option<Counter> {
    Some(Counter {
        name: text(name, 80)?,
        input_bytes: number::<u64>(input)?.checked_mul(scale)?,
        output_bytes: number::<u64>(output)?.checked_mul(scale)?,
    })
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Partition {
    pub device: String,
    pub total_kib: u64,
    pub used_kib: u64,
    pub available_kib: u64,
    pub mount: String,
}

fn partition(parts: &[&str]) -> Option<Partition> {
    let [device, total, used, available, mount] = parts else {
        return None;
    };
    let (total, used, available): (u64, u64, u64) =
        (number(total)?, number(used)?, number(available)?);
    if total == 0 || used > total || available > total {
        return None;
    }
    Some(Partition {
        device: text(device, 200)?,
        total_kib: total,
        used_kib: used,
        available_kib: available,
        mount: text(mount, 240)?,
    })
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Base {
    pub cpu_total: u64,
    pub cpu_idle: u64,
    pub cpu_cores: u32,
    pub memory_total_kib: u64,
    pub memory_available_kib: u64,
    pub swap_total_kib: u64,
    pub swap_free_kib: u64,
    pub load: [f64; 3],
    pub runnable: u32,
    pub tasks: u32,
    pub uptime_seconds: u64,
    pub kernel: Option<String>,
    pub os: Option<String>,
    pub networks: Rows<Counter>,
    pub disks: Rows<Counter>,
    pub partitions: Rows<Partition>,
}

fn pair(total: &str, free: &str, allow_zero: bool) -> Option<(u64, u64)> {
    let (a, b) = (number(total)?, number(free)?);
    (b <= a && (allow_zero || a > 0)).then_some((a, b))
}

pub fn parse_base(data: &str) -> Result<Base> {
    let (mut cpu, mut mem, mut swap, mut load, mut uptime) = (None, None, None, None, None);
    let (mut kernel, mut os) = (None, None);
    let (mut networks, mut disks, mut partitions) =
        (Collector::new(64), Collector::new(64), Collector::new(64));
    for line in protocol(data, "TIDETERM_MONITOR_BASE\t1", BASE_LIMIT)? {
        let parts: Vec<_> = line.split('\t').collect();
        match parts.as_slice() {
            ["cpu", total, idle, cores] => {
                once(
                    &mut cpu,
                    pair(total, idle, false).and_then(|(total, idle)| {
                        let cores: u32 = number(cores)?;
                        (cores > 0 && cores <= 65536).then_some((total, idle, cores))
                    }),
                )?;
            }
            ["mem", total, free] => once(&mut mem, pair(total, free, false))?,
            ["swap", total, free] => once(&mut swap, pair(total, free, true))?,
            ["load", one, five, fifteen, runnable, tasks] => {
                once(
                    &mut load,
                    (|| {
                        let averages = [
                            decimal(one, 1_000_000.0)?,
                            decimal(five, 1_000_000.0)?,
                            decimal(fifteen, 1_000_000.0)?,
                        ];
                        let (runnable, tasks): (u32, u32) = (number(runnable)?, number(tasks)?);
                        (runnable <= tasks).then_some((averages, runnable, tasks))
                    })(),
                )?;
            }
            ["uptime", value] => once(&mut uptime, number(value))?,
            ["kernel", value] => kernel = text(value, 160),
            ["os", value] => os = text(value, 160),
            ["net", name, rx, tx] => networks.row(counter(name, rx, tx, 1), |row| row.name.clone()),
            ["io", name, read, write] => {
                disks.row(counter(name, read, write, 512), |row| row.name.clone())
            }
            ["partition", fields @ ..] => {
                partitions.row(partition(fields), |row| row.mount.clone())
            }
            ["section", "net", value] => networks.status(value),
            ["section", "io", value] => disks.status(value),
            ["section", "partitions", value] => partitions.status(value),
            ["net", ..] => networks.malformed = true,
            ["io", ..] => disks.malformed = true,
            ["cpu" | "mem" | "swap" | "load" | "uptime", ..] => return Err("unsupported".into()),
            _ => {}
        }
    }
    let (cpu_total, cpu_idle, cpu_cores) = cpu.ok_or("unsupported")?;
    let (memory_total_kib, memory_available_kib) = mem.ok_or("unsupported")?;
    let (swap_total_kib, swap_free_kib) = swap.ok_or("unsupported")?;
    let (load, runnable, tasks) = load.ok_or("unsupported")?;
    Ok(Base {
        cpu_total,
        cpu_idle,
        cpu_cores,
        memory_total_kib,
        memory_available_kib,
        swap_total_kib,
        swap_free_kib,
        load,
        runnable,
        tasks,
        uptime_seconds: uptime.ok_or("unsupported")?,
        kernel,
        os,
        networks: networks.finish(),
        disks: disks.finish(),
        partitions: partitions.finish(),
    })
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Process {
    pid: u32,
    user: String,
    state: String,
    cpu_percent: f64,
    memory_percent: f64,
    rss_kib: u64,
    command: String,
}

fn process(parts: &[&str]) -> Option<Process> {
    let [pid, user, state, cpu, memory, rss, command] = parts else {
        return None;
    };
    let pid = number(pid)?;
    if pid == 0 {
        return None;
    }
    Some(Process {
        pid,
        user: text(user, 80)?,
        state: text(state, 24)?,
        cpu_percent: decimal(cpu, 1_000_000.0)?,
        memory_percent: decimal(memory, 100.0)?,
        rss_kib: number(rss)?,
        command: text(command, 160)?,
    })
}

#[derive(Clone, Debug, Serialize)]
pub struct Port {
    protocol: String,
    state: String,
    address: String,
}

fn port(parts: &[&str]) -> Option<Port> {
    let [proto, state, address] = parts else {
        return None;
    };
    if !matches!(*proto, "tcp" | "tcp6" | "udp" | "udp6") {
        return None;
    }
    Some(Port {
        protocol: (*proto).to_owned(),
        state: text(state, 32)?,
        address: text(address, 180)?,
    })
}

fn container_id(value: &str) -> Option<String> {
    (value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)))
    .then(|| value.to_owned())
}

#[derive(Clone, Debug, Serialize)]
pub struct Container {
    id: String,
    name: String,
    state: String,
    image: String,
    status: String,
}

fn container(parts: &[&str]) -> Option<Container> {
    let [id, name, state, image, status] = parts else {
        return None;
    };
    Some(Container {
        id: container_id(id)?,
        name: text(name, 160)?,
        state: text(state, 32)?,
        image: text(image, 200)?,
        status: text(status, 180)?,
    })
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContainerStat {
    id: String,
    cpu: String,
    memory: String,
    memory_percent: String,
    network: String,
    disk_io: String,
    pids: String,
}

fn container_stat(parts: &[&str]) -> Option<ContainerStat> {
    let [id, cpu, memory, memory_percent, network, disk_io, pids] = parts else {
        return None;
    };
    Some(ContainerStat {
        id: container_id(id)?,
        cpu: text(cpu, 24)?,
        memory: text(memory, 80)?,
        memory_percent: text(memory_percent, 24)?,
        network: text(network, 80)?,
        disk_io: text(disk_io, 80)?,
        pids: text(pids, 24)?,
    })
}

#[derive(Clone, Debug, Serialize)]
pub struct Service {
    unit: String,
    load: String,
    active: String,
    sub: String,
    description: String,
}

fn service(parts: &[&str]) -> Option<Service> {
    let [unit, load, active, sub, description] = parts else {
        return None;
    };
    if !unit.ends_with(".service") {
        return None;
    }
    Some(Service {
        unit: text(unit, 240)?,
        load: text(load, 32)?,
        active: text(active, 32)?,
        sub: text(sub, 32)?,
        description: if description.is_empty() {
            String::new()
        } else {
            text(description, 160)?
        },
    })
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Details {
    pub processes: Rows<Process>,
    pub ports: Rows<Port>,
    pub containers: Rows<Container>,
    pub container_stats: Rows<ContainerStat>,
    pub services: Rows<Service>,
}

pub fn parse_details(data: &str) -> Result<Details> {
    let (mut processes, mut ports, mut containers, mut container_stats, mut services) = (
        Collector::new(80),
        Collector::new(128),
        Collector::new(100),
        Collector::new(16),
        Collector::new(256),
    );
    for line in protocol(data, "TIDETERM_MONITOR_DETAILS\t1", DETAIL_LIMIT)? {
        let parts: Vec<_> = line.split('\t').collect();
        match parts.as_slice() {
            ["process", fields @ ..] => processes.row(process(fields), |row| row.pid.to_string()),
            ["port", fields @ ..] => ports.row(port(fields), |row| {
                format!("{}|{}|{}", row.protocol, row.state, row.address)
            }),
            ["container", fields @ ..] => containers.row(container(fields), |row| row.id.clone()),
            ["container_stat", fields @ ..] => {
                container_stats.row(container_stat(fields), |row| row.id.clone())
            }
            ["service", fields @ ..] => services.row(service(fields), |row| row.unit.clone()),
            ["section", "processes", value] => processes.status(value),
            ["section", "ports", value] => ports.status(value),
            ["section", "containers", value] => containers.status(value),
            ["section", "containerStats", value] => container_stats.status(value),
            ["section", "services", value] => services.status(value),
            _ => {}
        }
    }
    Ok(Details {
        processes: processes.finish(),
        ports: ports.finish(),
        containers: containers.finish(),
        container_stats: container_stats.finish(),
        services: services.finish(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    const SAMPLE: &str = "TIDETERM_MONITOR_BASE\t1\ncpu\t100\t70\t4\nmem\t1000\t250\nswap\t0\t0\nload\t1.0\t0.5\t0.2\t2\t85\nuptime\t500\nkernel\t6.1.0\nos\tLinux fixture\nnet\teth0\t4096\t512\nsection\tnet\tok\nio\tsda\t5\t8\nsection\tio\tok\npartition\t/dev/sda1\t100\t40\t60\t/\nsection\tpartitions\tok\nend\n";

    #[test]
    fn base_rejects_bad_counters_and_incomplete_protocol() {
        let base = parse_base(SAMPLE).unwrap();
        assert_eq!(base.cpu_total, 100);
        assert_eq!(base.cpu_cores, 4);
        assert_eq!(base.disks.rows[0].input_bytes, 5 * 512);
        assert_eq!(base.swap_total_kib, 0);
        for invalid in [
            SAMPLE.replace("cpu\t100", "cpu\t1"),
            SAMPLE.replace("load\t1.0", "load\tNaN"),
            SAMPLE.replace("swap\t0\t0", "swap\t0\t1"),
            SAMPLE.replace("uptime\t500\n", ""),
            SAMPLE.replace("end\n", ""),
            SAMPLE.replace("cpu\t100\t70\t4", "cpu\t100\t70\t4\ncpu\t100\t70\t4"),
        ] {
            assert!(parse_base(&invalid).is_err());
        }
        let duplicate = SAMPLE.replace(
            "net\teth0\t4096\t512",
            "net\teth0\t4096\t512\nnet\teth0\t9\t9",
        );
        assert_eq!(
            parse_base(&duplicate).unwrap().networks.quality,
            Quality::Partial
        );
        let overflow = SAMPLE.replace("io\tsda\t5", "io\tsda\t18446744073709551615");
        let bad = parse_base(&overflow).unwrap().disks;
        assert_eq!(bad.quality, Quality::Partial);
        assert!(bad.rows.is_empty());
    }

    #[test]
    fn details_are_bounded_and_unavailable_is_distinct_from_empty() {
        let id = "a".repeat(64);
        let data = format!(
            "TIDETERM_MONITOR_DETAILS\t1\nprocess\t12\tuser\tS\t12.0\t9\t4096\tworker\nprocess\t0\tuser\tS\t0\t0\t0\tinvalid\nsection\tprocesses\tok\nport\ttcp\tLISTEN\t[::]:22\nsection\tports\tok\ncontainer\t{id}\tapp\trunning\tapp:1\tUp\nsection\tcontainers\tok\nsection\tcontainerStats\tunavailable\nservice\torders.service\tloaded\tactive\trunning\tOrders\nsection\tservices\tok\nend\n"
        );
        let details = parse_details(&data).unwrap();
        assert_eq!(details.processes.quality, Quality::Partial);
        assert_eq!(details.processes.rows.len(), 1);
        assert_eq!(details.ports.rows[0].address, "[::]:22");
        assert_eq!(details.containers.rows.len(), 1);
        assert_eq!(details.container_stats.quality, Quality::Unavailable);
        assert_eq!(details.services.rows[0].active, "active");
        let large = format!(
            "TIDETERM_MONITOR_DETAILS\t1\n{}section\tprocesses\tok\nend\n",
            (1..=100)
                .map(|pid| format!("process\t{pid}\tuser\tR\t1\t2\t10\tcmd\n"))
                .collect::<String>()
        );
        let capped = parse_details(&large).unwrap().processes;
        assert_eq!(capped.rows.len(), 80);
        assert_eq!(capped.quality, Quality::Partial);
    }

    #[test]
    fn actual_linux_protocol() {
        let Some(directory) = std::env::var_os("TIDETERM_MONITOR_LINUX_FIXTURES") else {
            return;
        };
        let dir = std::path::PathBuf::from(directory);
        let base =
            parse_base(&std::fs::read_to_string(dir.join("phase110-linux-base.tsv")).unwrap())
                .unwrap();
        let details = parse_details(
            &std::fs::read_to_string(dir.join("phase110-linux-details.tsv")).unwrap(),
        )
        .unwrap();
        assert!(base.cpu_cores > 0 && base.memory_total_kib > 0);
        assert!(matches!(
            details.processes.quality,
            Quality::Ok | Quality::Partial
        ));
        assert!(!details.processes.rows.is_empty());
    }
}
