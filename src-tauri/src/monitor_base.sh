# TideTerm fixed Linux base sample (POSIX sh).
LC_ALL=C
export LC_ALL
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
export PATH
bounded() {
    seconds=$1
    shift
    if command -v timeout >/dev/null 2>&1; then timeout "$seconds" "$@"; else "$@"; fi
}
printf 'TIDETERM_MONITOR_BASE\t1\n'
awk '/^cpu / {for(i=2;i<=9 && i<=NF;i++) total+=$i; idle=$5+$6}
     /^cpu[0-9]+ / {cores++}
     END {if(total>0 && cores>0) printf "cpu\t%.0f\t%.0f\t%d\n",total,idle,cores}' /proc/stat 2>/dev/null
awk '/^MemTotal:/ {total=$2}
     /^MemAvailable:/ {available=$2; have_available=1}
     /^MemFree:/ {free=$2}
     /^Buffers:/ {buffers=$2}
     /^Cached:/ {cached=$2}
     /^SReclaimable:/ {reclaim=$2}
     /^Shmem:/ {shared=$2}
     /^SwapTotal:/ {swap=$2; have_swap=1}
     /^SwapFree:/ {swapfree=$2}
     END {
       if(!have_available) available=free+buffers+cached+reclaim-shared
       if(available<0) available=0
       if(available>total) available=total
       if(total>0) printf "mem\t%.0f\t%.0f\n",total,available
       if(have_swap) printf "swap\t%.0f\t%.0f\n",swap,swapfree
     }' /proc/meminfo 2>/dev/null
awk 'NF>=4 {split($4,t,"/"); printf "load\t%s\t%s\t%s\t%s\t%s\n",$1,$2,$3,t[1],t[2]; exit}' /proc/loadavg 2>/dev/null
awk 'NF>=1 {printf "uptime\t%.0f\n",int($1); exit}' /proc/uptime 2>/dev/null
uname -r 2>/dev/null | awk 'NR==1 {gsub(/[\t\r]/," "); printf "kernel\t%.160s\n",$0}'
awk '/^PRETTY_NAME=/ {sub(/^[^=]*=/,""); sub(/^"/,""); sub(/"$/,"");gsub(/[\t\r]/," "); printf "os\t%.160s\n",$0; exit}' /etc/os-release 2>/dev/null

if [ -r /proc/net/dev ]; then
    awk 'NR>2 && NF>=10 {
           name=$1; sub(/:$/,"",name)
           if(name=="lo") next
           if(++n<=64) printf "net\t%s\t%s\t%s\n",name,$2,$10
         }
         END {printf "section\tnet\t%s\n",(n>64?"partial":"ok")}' /proc/net/dev 2>/dev/null
else
    printf 'section\tnet\tunavailable\n'
fi

# Only leaf whole-block devices. Exclude partitions, RAM/loop devices and
# stacked DM/RAID devices to avoid counting the same sectors twice.
count=0
status=ok
for block in /sys/block/*; do
    [ -r "$block/stat" ] || continue
    name=${block##*/}
    case "$name" in loop*|ram*|zram*|fd*|sr*) continue ;; esac
    set -- "$block"/slaves/*
    [ -e "$1" ] && continue
    if [ "$count" -ge 64 ]; then status=partial; break; fi
    if IFS=' ' read -r reads merged_read read_sectors read_ms writes merged_write write_sectors rest < "$block/stat"; then
        printf 'io\t%s\t%s\t%s\n' "$name" "$read_sectors" "$write_sectors"
        count=$((count+1))
    fi
done
[ "$count" -gt 0 ] || status=unavailable
printf 'section\tio\t%s\n' "$status"

# GNU/BusyBox df, local mounts only. The exit marker is produced even on a
# utility error, so incomplete inventories cannot be mistaken for empty ones.
{
    bounded 4 df -Pk -l 2>/dev/null
    printf '__tide_exit__ %s\n' "$?"
} | awk '
  $1=="__tide_exit__" {code=$2; next}
  NR>1 && NF>=6 && $2~/^[0-9]+$/ && $3~/^[0-9]+$/ && $4~/^[0-9]+$/ {
    mount=$6; for(i=7;i<=NF;i++) mount=mount " " $i
    if(mount!="/" && ($1=="tmpfs" || $1=="devtmpfs" || $1=="none" || $1=="proc" || $1=="sysfs")) next
    if(++n<=64) printf "partition\t%.200s\t%s\t%s\t%s\t%.240s\n",$1,$2,$3,$4,mount
  }
  END {
    state=(n==0?"unavailable":(code!=0 || n>64?"partial":"ok"))
    printf "section\tpartitions\t%s\n",state
  }'
printf 'end\n'
