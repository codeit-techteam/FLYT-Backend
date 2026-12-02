// FLYT — Private PostgreSQL migration runner (APPROVAL-GATED, Incremental only)
// =============================================================================
// Audited 2026-12-02 (live, read-only). See docs/azure-private-postgres/AUDIT.md.
//
// SAFETY: Deploy ONLY with `az deployment group what-if` first and explicit
// human approval (see deploy-whatif.sh). Mode is Incremental: this template
// never deletes existing subnets, the VNet, PostgreSQL, or App Services.
// App Service VNet integration is intentionally NOT redefined here — flyt-api
// and flyt-worker are already integrated (flyt-appservice-integration) and
// redefining Microsoft.Web/sites from this template risks config drift.
//
// Defaults create ONLY: runner NSG, runner subnet, NIC, VM (+ identity).
// PostgreSQL Private Endpoint + privatelink DNS zone are OFF by default
// (createPostgresPrivateEndpoint=false) and need a separate approval, because
// they change how every VNet client resolves flyt-prod-postgres.

targetScope = 'resourceGroup'

@description('Azure region. Audited resources are in Central India.')
param location string = resourceGroup().location

@description('Existing VNet. Do NOT create a second VNet.')
param vnetName string = 'rg-flyt-production-vnet'

@description('Dedicated runner subnet name (migration runner only).')
param runnerSubnetName string = 'flyt-migration-runner-subnet'

@description('Audited free range: VNet is 10.0.0.0/24 + 10.0.1.0/24; used: 10.0.1.0/26 appsvc, 10.0.1.64/27 postgres-delegated, 10.0.1.96/27 private-endpoints. 10.0.1.128/27 is free and leaves 10.0.1.192/26 for a future AzureBastionSubnet.')
param runnerSubnetPrefix string = '10.0.1.128/27'

@description('Existing private-endpoints subnet (Redis PE lives here today).')
param privateEndpointsSubnetName string = 'flyt-private-endpoints-subnet'

@description('Optional: existing NAT gateway resource id to give the no-public-IP VM egress (e.g. flyt-appservice-nat). Default outbound access is retired for new Azure VMs, so set this or provide another egress path before first boot.')
param natGatewayId string = ''

@description('Runner VM name.')
param vmName string = 'flyt-migration-runner'

@description('VM size verified present in Central India SKUs. Standard_B2s_v2 is zone-restricted in zones 1-2 for this subscription, so vmZone defaults to 3. Re-check with: az vm list-skus -l centralindia --resource-type virtualMachines')
param vmSize string = 'Standard_B2s_v2'

@description('Availability zone (empty string = no zone). B2s_v2 was restricted in Central India zones 1 and 2 at audit time.')
param vmZone string = '3'

@description('Non-root admin user (SSH key only, password auth disabled). Day-to-day management should use Azure Run Command; this account is break-glass via Bastion/serial only.')
param adminUsername string = 'flytrunner'

@description('SSH public key (NOT a private key, NOT a password). Supply at deploy time; never commit a real key in parameters files.')
param adminSshPublicKey string

@description('Ubuntu image SKU. Verify Gen2 availability before deploy: az vm image list -l centralindia --publisher Canonical --offer ubuntu-24_04-lts --all -o table')
param vmImageSku string = 'server'

@description('OS disk size (GB). npm ci + Prisma need headroom; runner caches stay small.')
param osDiskSizeGb int = 64

@description('Create Azure Bastion (needs a /26 subnet named exactly AzureBastionSubnet). Off by default: Azure Run Command is the audited, zero-inbound management path.')
param deployBastion bool = false

@description('Free /26 reserved for a future AzureBastionSubnet (only used when deployBastion=true).')
param bastionSubnetPrefix string = '10.0.1.192/26'

@description('APPROVAL-GATED: create PostgreSQL private endpoint + privatelink.postgres.database.azure.com zone/link/zone-group. Keep false until the change window in docs/azure-private-postgres/DISABLE-PUBLIC-ACCESS-RUNBOOK.md is approved.')
param createPostgresPrivateEndpoint bool = false

@description('Existing PostgreSQL Flexible Server (referenced, never replaced).')
param postgresServerName string = 'flyt-prod-postgres'

@description('Private DNS zone REQUIRED by the flexible-server Private Link resource (groupId postgresqlServer). The existing flyt-prod-postgres.private.postgres.database.azure.com zone is a delegated-subnet zone with only an SOA record — it does not serve private endpoints.')
param postgresPrivateDnsZoneName string = 'privatelink.postgres.database.azure.com'

@description('Optional Data Collection Rule resource id (DCRs send to Log Analytics; a workspace id is NOT a DCR id). When set, installs Azure Monitor Agent and creates a DCR association. Leave empty until an approved DCR exists.')
param dataCollectionRuleId string = ''

@description('Resource tags.')
param tags object = {
  workload: 'flyt'
  purpose: 'production-database-migrations'
  managedBy: 'bicep-migration-runner'
}

// ---------------------------------------------------------------- existing ---
resource vnet 'Microsoft.Network/virtualNetworks@2024-05-01' existing = {
  name: vnetName
}

resource privateEndpointsSubnet 'Microsoft.Network/virtualNetworks/subnets@2024-05-01' existing = {
  parent: vnet
  name: privateEndpointsSubnetName
}

resource postgres 'Microsoft.DBforPostgreSQL/flexibleServers@2024-08-01' existing = {
  name: postgresServerName
}

// --------------------------------------------------------------------- NSG ---
// Least privilege: no inbound at all (no public IP; management is control-plane
// Run Command / optional Bastion). Outbound is allow-list + explicit deny.
resource runnerNsg 'Microsoft.Network/networkSecurityGroups@2024-05-01' = {
  name: '${vmName}-nsg'
  location: location
  tags: tags
  properties: {
    securityRules: [
      {
        name: 'DenyAllInbound'
        properties: {
          description: 'No inbound. Management via Azure Run Command or Bastion only.'
          protocol: '*'
          sourcePortRange: '*'
          destinationPortRange: '*'
          sourceAddressPrefix: '*'
          destinationAddressPrefix: '*'
          access: 'Deny'
          priority: 100
          direction: 'Inbound'
        }
      }
      {
        name: 'AllowPostgresToVirtualNetwork'
        properties: {
          description: 'Prisma/psql to PostgreSQL private endpoint in VNet only.'
          protocol: 'Tcp'
          sourcePortRange: '*'
          destinationPortRange: '5432'
          sourceAddressPrefix: 'VirtualNetwork'
          destinationAddressPrefix: 'VirtualNetwork'
          access: 'Allow'
          priority: 100
          direction: 'Outbound'
        }
      }
      {
        name: 'AllowDnsToAzureWireserver'
        properties: {
          description: 'Azure DNS via wireserver.'
          protocol: '*'
          sourcePortRange: '*'
          destinationPortRange: '53'
          sourceAddressPrefix: 'VirtualNetwork'
          destinationAddressPrefix: '168.63.129.16/32'
          access: 'Allow'
          priority: 110
          direction: 'Outbound'
        }
      }
      {
        name: 'AllowAzurePlatformOutbound'
        properties: {
          description: 'Azure wireserver for VM agent and managed identity.'
          protocol: '*'
          sourcePortRange: '*'
          destinationPortRange: '*'
          sourceAddressPrefix: 'VirtualNetwork'
          destinationAddressPrefix: '168.63.129.16/32'
          access: 'Allow'
          priority: 111
          direction: 'Outbound'
        }
      }
      {
        name: 'AllowHttpsOutbound'
        properties: {
          description: 'HTTPS to GitHub, npm, NodeSource and Ubuntu archives.'
          protocol: 'Tcp'
          sourcePortRange: '*'
          destinationPortRange: '443'
          sourceAddressPrefix: 'VirtualNetwork'
          destinationAddressPrefix: 'Internet'
          access: 'Allow'
          priority: 120
          direction: 'Outbound'
        }
      }
      {
        name: 'AllowNtpOutbound'
        properties: {
          description: 'Clock sync for TLS and tokens.'
          protocol: 'Udp'
          sourcePortRange: '*'
          destinationPortRange: '123'
          sourceAddressPrefix: 'VirtualNetwork'
          destinationAddressPrefix: 'Internet'
          access: 'Allow'
          priority: 130
          direction: 'Outbound'
        }
      }
      {
        name: 'DenyAllOtherOutbound'
        properties: {
          description: 'Deny all other outbound including public Postgres.'
          protocol: '*'
          sourcePortRange: '*'
          destinationPortRange: '*'
          sourceAddressPrefix: '*'
          destinationAddressPrefix: '*'
          access: 'Deny'
          priority: 4096
          direction: 'Outbound'
        }
      }
    ]
  }
}

// ------------------------------------------------------------------ subnet ---
resource runnerSubnet 'Microsoft.Network/virtualNetworks/subnets@2024-05-01' = {
  parent: vnet
  name: runnerSubnetName
  properties: {
    addressPrefix: runnerSubnetPrefix
    networkSecurityGroup: { id: runnerNsg.id }
    natGateway: !empty(natGatewayId) ? { id: natGatewayId } : null
    privateEndpointNetworkPolicies: 'Disabled'
    privateLinkServiceNetworkPolicies: 'Enabled'
  }
}

resource bastionSubnet 'Microsoft.Network/virtualNetworks/subnets@2024-05-01' = if (deployBastion) {
  parent: vnet
  name: 'AzureBastionSubnet'
  properties: {
    addressPrefix: bastionSubnetPrefix
    privateEndpointNetworkPolicies: 'Disabled'
    privateLinkServiceNetworkPolicies: 'Enabled'
  }
}

resource bastionPublicIp 'Microsoft.Network/publicIPAddresses@2024-05-01' = if (deployBastion) {
  name: '${vmName}-bastion-pip'
  location: location
  tags: tags
  sku: { name: 'Standard' }
  properties: { publicIPAllocationMethod: 'Static' }
  zones: !empty(vmZone) ? [vmZone] : null
}

resource bastion 'Microsoft.Network/bastionHosts@2024-05-01' = if (deployBastion) {
  name: '${vmName}-bastion'
  location: location
  tags: tags
  sku: { name: 'Basic' }
  properties: {
    ipConfigurations: [
      {
        name: 'bastion-ipconfig'
        properties: {
          subnet: { id: bastionSubnet.id }
          publicIPAddress: { id: bastionPublicIp.id }
        }
      }
    ]
  }
}

// ---------------------------------------------------------------------- VM ---
resource runnerNic 'Microsoft.Network/networkInterfaces@2024-05-01' = {
  name: '${vmName}-nic'
  location: location
  tags: tags
  properties: {
    ipConfigurations: [
      {
        name: 'ipconfig1'
        properties: {
          privateIPAllocationMethod: 'Dynamic'
          subnet: { id: runnerSubnet.id }
          // No publicIPAddress property: the VM has no public IP.
        }
      }
    ]
    networkSecurityGroup: { id: runnerNsg.id }
    enableAcceleratedNetworking: false // B-series does not support accelerated networking.
  }
}

resource runnerVm 'Microsoft.Compute/virtualMachines@2024-07-01' = {
  name: vmName
  location: location
  tags: tags
  zones: !empty(vmZone) ? [vmZone] : null
  identity: { type: 'SystemAssigned' }
  properties: {
    hardwareProfile: { vmSize: vmSize }
    storageProfile: {
      imageReference: {
        publisher: 'Canonical'
        offer: 'ubuntu-24_04-lts'
        sku: vmImageSku
        version: 'latest'
      }
      osDisk: {
        createOption: 'FromImage'
        diskSizeGB: osDiskSizeGb
        deleteOption: 'Delete'
        managedDisk: {
          storageAccountType: 'Premium_LRS'
          // Platform-managed encryption at rest is on by default for managed
          // disks. Customer-managed keys / encryption-at-host are a separate,
          // approval-gated decision (B-series + host-encryption support vary).
        }
      }
    }
    osProfile: {
      computerName: vmName
      adminUsername: adminUsername
      linuxConfiguration: {
        disablePasswordAuthentication: true
        ssh: {
          publicKeys: [
            {
              path: '/home/${adminUsername}/.ssh/authorized_keys'
              keyData: adminSshPublicKey
            }
          ]
        }
        patchSettings: {
          patchMode: 'AutomaticByPlatform'
          assessmentMode: 'ImageDefault'
        }
      }
    }
    securityProfile: {
      securityType: 'TrustedLaunch'
      uefiSettings: { secureBootEnabled: true, vTpmEnabled: true }
    }
    networkProfile: {
      networkInterfaces: [{ id: runnerNic.id, properties: { deleteOption: 'Delete' } }]
    }
    diagnosticsProfile: {
      bootDiagnostics: { enabled: true } // Managed boot diagnostics (no storage account secret to manage).
    }
  }
}

// Azure Monitor Agent + DCR association (only when a workspace is supplied).
resource ama 'Microsoft.Compute/virtualMachines/extensions@2024-07-01' = if (!empty(dataCollectionRuleId)) {
  parent: runnerVm
  name: 'AzureMonitorLinuxAgent'
  location: location
  properties: {
    publisher: 'Microsoft.Azure.Monitor'
    type: 'AzureMonitorLinuxAgent'
    typeHandlerVersion: '1.0'
    autoUpgradeMinorVersion: true
    enableAutomaticUpgrade: true
  }
}

resource dcrAssociation 'Microsoft.Insights/dataCollectionRuleAssociations@2023-03-11' = if (!empty(dataCollectionRuleId)) {
  name: '${vmName}-dcr'
  scope: runnerVm
  properties: {
    // Operator supplies/creates the DCR separately; this association is a
    // placeholder name to be pointed at that DCR before enabling LAW mode.
    // See docs/azure-private-postgres/SECURITY-CHECKLIST.md (monitoring).
    description: 'FLYT migration runner syslog/auth monitoring. Replace dataCollectionRuleId with the approved DCR before first deploy with a workspace set.'
    dataCollectionRuleId: dataCollectionRuleId
  }
}

// ------------------------------------------- PostgreSQL private endpoint ---
// OFF by default. When enabled (separate approval): PE in the EXISTING
// private-endpoints subnet + NEW privatelink zone + VNet link + zone group,
// so flyt-prod-postgres.postgres.database.azure.com resolves privately for
// every VNet client (runner, flyt-api, flyt-worker). Nothing here disables
// public access — that is the last, separately-approved step.
resource postgresPrivateDnsZone 'Microsoft.Network/privateDnsZones@2020-06-01' = if (createPostgresPrivateEndpoint) {
  name: postgresPrivateDnsZoneName
  location: 'global'
  tags: tags
}

resource postgresDnsLink 'Microsoft.Network/privateDnsZones/virtualNetworkLinks@2020-06-01' = if (createPostgresPrivateEndpoint) {
  parent: postgresPrivateDnsZone
  name: 'flyt-vnet-link'
  location: 'global'
  properties: {
    registrationEnabled: false
    virtualNetwork: { id: vnet.id }
  }
}

resource postgresPe 'Microsoft.Network/privateEndpoints@2024-05-01' = if (createPostgresPrivateEndpoint) {
  name: 'flyt-postgres-private-endpoint'
  location: location
  tags: tags
  properties: {
    subnet: { id: privateEndpointsSubnet.id }
    privateLinkServiceConnections: [
      {
        name: 'flyt-postgres-connection'
        properties: {
          privateLinkServiceId: postgres.id
          groupIds: ['postgresqlServer'] // Verified live: az network private-link-resource list
        }
      }
    ]
  }
  dependsOn: [postgresDnsLink]
}

resource postgresPeDnsGroup 'Microsoft.Network/privateEndpoints/privateDnsZoneGroups@2024-05-01' = if (createPostgresPrivateEndpoint) {
  parent: postgresPe
  name: 'default'
  properties: {
    privateDnsZoneConfigs: [
      {
        name: 'postgres-privatelink'
        properties: { privateDnsZoneId: postgresPrivateDnsZone.id }
      }
    ]
  }
}

// ------------------------------------------------------------------ outputs --
output runnerVmName string = runnerVm.name
output runnerVmPrincipalId string = runnerVm.identity.principalId
output runnerSubnetId string = runnerSubnet.id
output runnerPrivateIp string = runnerNic.properties.ipConfigurations[0].properties.privateIPAddress
output postgresPrivateEndpointId string = createPostgresPrivateEndpoint ? postgresPe.id : ''
output nextStep string = 'Do NOT register the runner or run production migrations until docs/azure-private-postgres/MIGRATION-RUNBOOK.md gates pass. Management: az vm run-command invoke (no SSH exposure).'
