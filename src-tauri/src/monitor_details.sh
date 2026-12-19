# TideTerm fixed Linux inventory sample (POSIX sh). Never collect argv,
# environment variables, file content or container configuration.
LC_ALL=C
SYSTEMD_COLORS=0
export LC_ALL SYSTEMD_COLORS
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
export PATH
bounded() {
    seconds=$1
    shift
    if command -v timeout >/dev/null 2>&1; then timeout "$seconds" "$@"; else "$@"; fi
}
printf 'TIDETERM_MONITOR_DETAILS\t1\n'
{
    bounded 4 ps -eo pid=,user=,stat=,pcpu=,pmem=,rss=,comm= --sort=-pcpu 2>/dev/null
    printf '__tide_exit__ %s\n' "$?"
} | awk '
  $1=="__tide_exit__" {code=$2; next}
  NF>=7 && $1~/^[0-9]+$/ {
    command=$7; for(i=8;i<=NF;i++) command=command " " $i
    if(++n<=80) printf "process\t%s\t%.80s\t%.24s\t%s\t%s\t%s\t%.160s\n",$1,$2,$3,$4,$5,$6,command
  }
  END {
    state=(code!=0 ? (n?"partial":"unavailable") : (n>80?"partial":"ok"))
    printf "section\tprocesses\t%s\n",state
  }'

if command -v ss >/dev/null 2>&1; then
    {
        bounded 4 ss -H -lntu 2>/dev/null
        printf '__tide_exit__ %s\n' "$?"
    } | awk '
      $1=="__tide_exit__" {code=$2; next}
      NF>=6 && ($1=="tcp" || $1=="udp" || $1=="tcp6" || $1=="udp6") {
        if(++n<=128) printf "port\t%s\t%.32s\t%.180s\n",$1,$2,$5
      }
      END {
        state=(code!=0?(n?"partial":"unavailable"):(n>128?"partial":"ok"))
        printf "section\tports\t%s\n",state
      }'
elif command -v netstat >/dev/null 2>&1; then
    {
        bounded 4 netstat -lntu 2>/dev/null
        printf '__tide_exit__ %s\n' "$?"
    } | awk '
      $1=="__tide_exit__" {code=$2; next}
      NF>=5 && ($1=="tcp" || $1=="udp" || $1=="tcp6" || $1=="udp6") {
        if(++n<=128) printf "port\t%s\t%.32s\t%.180s\n",$1,(NF>=6?$6:"UNCONN"),$4
      }
      END {
        state=(code!=0?(n?"partial":"unavailable"):(n>128?"partial":"ok"))
        printf "section\tports\t%s\n",state
      }'
else
    printf 'section\tports\tunavailable\n'
fi

# Monitor the selected Linux host's local daemon, including a standard
# rootless Docker socket. An inherited remote Docker context is not a target.
unset DOCKER_HOST DOCKER_CONTEXT DOCKER_TLS_VERIFY DOCKER_CERT_PATH
docker_socket=/var/run/docker.sock
user_id=$(id -u 2>/dev/null)
case "$user_id" in
    ''|*[!0-9]*) ;;
    *) if [ -S "/run/user/$user_id/docker.sock" ]; then docker_socket=/run/user/$user_id/docker.sock; fi ;;
esac
if command -v docker >/dev/null 2>&1 && [ -S "$docker_socket" ]; then
    # Capture at most 100 inventory rows. Only validated full hexadecimal IDs
    # become arguments to the read-only stats request.
    containers=$(
        {
            bounded 4 docker --host "unix://$docker_socket" ps -a --no-trunc --format '{{.ID}}\t{{.Names}}\t{{.State}}\t{{.Image}}\t{{.Status}}' 2>/dev/null
            printf '__tide_exit__\t%s\n' "$?"
        } | awk -F '\t' '
          $1=="__tide_exit__" {code=$2; next}
          NF>=5 && length($1)==64 && $1!~/[^0-9a-f]/ {
            if(++n<=100) printf "container\t%s\t%.160s\t%.32s\t%.200s\t%.180s\n",$1,$2,$3,$4,$5
          }
          END {
            state=(code!=0?(n?"partial":"unavailable"):(n>100?"partial":"ok"))
            printf "section\tcontainers\t%s\n",state
          }'
    )
    printf '%s\n' "$containers"
    running=$(printf '%s\n' "$containers" | awk -F '\t' '$1=="container" && $4=="running" && length($2)==64 && $2!~/[^0-9a-f]/ {if(++n<=16) printf "%s ",$2}')
    running_count=$(printf '%s\n' "$containers" | awk -F '\t' '$1=="container" && $4=="running" {n++} END {print n+0}')
    inventory_status=$(printf '%s\n' "$containers" | awk -F '\t' '$1=="section" && $2=="containers" {print $3}')
    if [ -n "$running" ]; then
        set -- $running
        {
            bounded 5 docker --host "unix://$docker_socket" stats --no-stream --no-trunc --format '{{.ID}}\t{{.CPUPerc}}\t{{.MemUsage}}\t{{.MemPerc}}\t{{.NetIO}}\t{{.BlockIO}}\t{{.PIDs}}' "$@" 2>/dev/null
            printf '__tide_exit__\t%s\n' "$?"
        } | awk -F '\t' -v required="$running_count" -v inventory="$inventory_status" '
          $1=="__tide_exit__" {code=$2; next}
          NF>=7 && length($1)==64 && $1!~/[^0-9a-f]/ {
            if(++n<=16) printf "container_stat\t%s\t%.24s\t%.80s\t%.24s\t%.80s\t%.80s\t%.24s\n",$1,$2,$3,$4,$5,$6,$7
          }
          END {
            state=(code!=0?(n?"partial":"unavailable"):(n<required || n>16 || inventory!="ok"?"partial":"ok"))
            printf "section\tcontainerStats\t%s\n",state
          }'
    elif printf '%s\n' "$containers" | grep -q '^section[[:space:]]containers[[:space:]]ok$'; then
        printf 'section\tcontainerStats\tok\n'
    else
        printf 'section\tcontainerStats\tunavailable\n'
    fi
else
    printf 'section\tcontainers\tunavailable\nsection\tcontainerStats\tunavailable\n'
fi

if command -v systemctl >/dev/null 2>&1; then
    unset DBUS_SYSTEM_BUS_ADDRESS SYSTEMD_BUS_ADDRESS
    {
        bounded 4 systemctl --no-pager --no-legend --plain --full list-units --type=service --all 2>/dev/null
        printf '__tide_exit__ %s\n' "$?"
    } | awk '
      $1=="__tide_exit__" {code=$2; next}
      NF>=4 && $1~/\.service$/ {
        desc=$5; for(i=6;i<=NF;i++) desc=desc " " $i
        if(++n<=256) printf "service\t%.240s\t%.32s\t%.32s\t%.32s\t%.160s\n",$1,$2,$3,$4,desc
      }
      END {
        state=(code!=0?(n?"partial":"unavailable"):(n>256?"partial":"ok"))
        printf "section\tservices\t%s\n",state
      }'
else
    printf 'section\tservices\tunavailable\n'
fi
printf 'end\n'
