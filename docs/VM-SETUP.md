# Building the VM from nothing

This follows the course's Lab 1.1 environment: an **Ubuntu Server 22.04 LTS** virtual machine with Docker, reached from the host computer over a Host-only network. At the end, CloudShelf runs on the VM and opens in the host's browser.

Time: about 30 minutes, most of it the Ubuntu install and the first image build.

## 1. Create the VM (Windows + VirtualBox)

1. Install **VirtualBox** from virtualbox.org.
2. Download **Ubuntu Server 22.04 LTS** (the `.iso`) from ubuntu.com/download/server.
3. VirtualBox → **New**:
   - Name `CloudShelf-VM`, Type Linux, Version Ubuntu (64-bit), and select the ISO.
   - Tick **Skip Unattended Installation**, so you choose the options yourself in step 2.
   - Memory **4096 MB**, CPUs **2**, disk **25 GB**.
4. VM **Settings → Network**:
   - Adapter 1: **NAT**. This is the VM's internet, for apt, Docker Hub and GitHub.
   - Adapter 2: tick *Enable*, choose **Host-only Adapter**. This is how Windows reaches the VM, on a `192.168.56.x` address.

> On a Mac, UTM works the same way: an Ubuntu Server 22.04 ARM64 VM with **Shared Network**. Docker and every image used here (`node:22-alpine`, `mysql:8.4`, `mongo:7`, `redis:8-alpine`) run on ARM64 too.

## 2. Install Ubuntu Server

Start the VM and accept the defaults, except:

- **Profile**: pick a username and a password you will remember.
- **SSH**: tick **Install OpenSSH server**.
- **Featured snaps**: tick none. Docker is installed properly in step 4, not as a snap.

When it reboots, log in on the VM console and find its addresses:

```bash
ip -4 addr | grep inet
# 10.0.2.15        <- NAT (internet)
# 192.168.56.101   <- Host-only: this is the address Windows uses
```

## 3. Work from Windows over SSH (optional, nicer than the console)

```powershell
ssh <your-username>@192.168.56.101
```

## 4. Install CloudShelf (one command)

On the VM:

```bash
sudo apt-get update && sudo apt-get install -y git
git clone https://github.com/<your-username>/cloudshelf.git ~/cloudshelf
cd ~/cloudshelf
./scripts/vm-setup.sh
```

`vm-setup.sh` does five things, and prints each one as it goes:

1. Installs **Docker Engine + Compose** from Docker's official apt repository, and adds you to the `docker` group.
2. Uses the code in `~/cloudshelf`.
3. Runs `make-env.sh`, which creates `.env` with random database passwords, a random JWT secret and an admin password.
4. Runs `docker compose up -d --build --wait`, which builds the four Node images and starts all 7 containers in dependency order.
5. Runs `smoke-test.sh`: 86 end-to-end checks, which should all PASS.

It ends by printing the address to open from Windows and where the admin login is.

**Log out and back in once** afterwards, so `docker` works without `sudo`.

## 5. Open it from Windows

- Member site: `http://192.168.56.101:8000`, using your Host-only address.
- Admin dashboard: `http://192.168.56.101:8000/dashboard`.
- Admin login: `grep ADMIN_ ~/cloudshelf/.env` on the VM.

Only port 8000 (the gateway) is published. The databases and the three services can't be reached from Windows at all, by design. To look inside one, use `docker compose exec`:

```bash
docker compose exec db sh -c 'mysql -u"$MYSQL_USER" -p"$MYSQL_PASSWORD" "$MYSQL_DATABASE" -e "SELECT id,title,available_copies FROM books"'
docker compose exec mongo mongosh -u admin -p "$(grep ^MONGO_PASSWORD= .env | cut -d= -f2)" --authenticationDatabase admin cloudshelf_db --eval 'db.loans.find().limit(3)'
docker compose exec redis redis-cli KEYS 'basket:*'
```

## 6. Useful commands during the demo

```bash
docker compose ps                            # all 7 healthy?
curl -s localhost:8000/health                # gateway health
docker compose logs -f loan-service          # live JSON logs
docker compose stop catalog-service          # failure demo: browse fails with 503, other services keep working...
docker compose start catalog-service         # ...and recovers
./scripts/smoke-test.sh                      # prove everything still works
docker compose down -v && docker compose up -d --build --wait   # fresh database
```

## 7. Keep the same IP after a reboot (optional)

VirtualBox may hand out a different Host-only address after a restart. To pin it, find the interface name with `ip -br addr` (for example `enp0s8`), then:

```bash
sudo tee /etc/netplan/60-hostonly.yaml >/dev/null <<'EOF'
network:
  version: 2
  ethernets:
    enp0s8:
      dhcp4: false
      addresses: [192.168.56.10/24]
EOF
sudo chmod 600 /etc/netplan/60-hostonly.yaml
sudo netplan apply
```

## 8. Continuous deployment to this VM (Lab 7.2)

1. GitHub repo → Settings → Actions → Runners → **New self-hosted runner** → Linux. Run the commands it shows inside `~/actions-runner` on the VM.
2. Run `sudo ./svc.sh install && sudo ./svc.sh start`.
3. GitHub repo → Settings → Secrets and variables → Actions → **Variables** → add `DEPLOY_ENABLED` = `true`.

From then on, every merge to `main` runs the tests on GitHub. If they pass, the runner on this VM pulls the code, rebuilds the four app containers (the databases are left alone), and runs the smoke test.

## Troubleshooting

| Problem | Fix |
|---|---|
| `permission denied ... docker.sock` | log out and back in (the `docker` group applies to new logins), or prefix with `sudo` |
| No `192.168.56.x` address | VM powered off → Settings → Network → Adapter 2 → Host-only Adapter, then start again |
| `apt` or `git clone` can't reach the internet | Adapter 1 must be NAT (or Bridged) |
| Build is very slow or a container is killed | give the VM 4 GB RAM; check with `free -h` |
| `Access denied for user` after changing `.env` | `docker compose down -v` then `up -d --build` (MySQL only reads its password on an empty volume) |
