"""Resource Graph queries, one per dataset. Restricted to the selected subscriptions."""

PAAS_TYPES = [
    "microsoft.keyvault/vaults", "microsoft.storage/storageaccounts", "microsoft.sql/servers",
    "microsoft.dbforpostgresql/flexibleservers", "microsoft.dbforpostgresql/servers",
    "microsoft.dbformysql/flexibleservers", "microsoft.documentdb/databaseaccounts",
    "microsoft.servicebus/namespaces", "microsoft.eventhub/namespaces",
    "microsoft.containerregistry/registries", "microsoft.web/sites", "microsoft.apimanagement/service",
    "microsoft.containerservice/managedclusters", "microsoft.cognitiveservices/accounts",
    "microsoft.search/searchservices", "microsoft.cache/redis", "microsoft.datafactory/factories",
    "microsoft.synapse/workspaces", "microsoft.databricks/workspaces",
    "microsoft.appconfiguration/configurationstores", "microsoft.eventgrid/topics",
    "microsoft.eventgrid/domains", "microsoft.signalrservice/signalr",
    "microsoft.machinelearningservices/workspaces", "microsoft.app/managedenvironments",
    "microsoft.operationalinsights/workspaces",
    # compute / app platforms and other Internet-reachable services
    "microsoft.app/containerapps", "microsoft.containerinstance/containergroups", "microsoft.web/staticsites",
    "microsoft.sql/managedinstances", "microsoft.appplatform/spring", "microsoft.devices/iothubs",
    "microsoft.kusto/clusters", "microsoft.batch/batchaccounts", "microsoft.signalrservice/webpubsub",
    "microsoft.eventgrid/namespaces", "microsoft.dashboard/grafana", "microsoft.purview/accounts",
    "microsoft.hdinsight/clusters",
]

INFRA_TYPES = [
    "microsoft.network/virtualnetworkgateways", "microsoft.network/localnetworkgateways",
    "microsoft.network/connections", "microsoft.network/expressroutecircuits",
    "microsoft.network/azurefirewalls", "microsoft.network/bastionhosts", "microsoft.network/natgateways",
    "microsoft.network/virtualwans", "microsoft.network/virtualhubs", "microsoft.network/vpngateways",
    "microsoft.network/expressroutegateways", "microsoft.network/ddosprotectionplans",
    "microsoft.network/networkvirtualappliances", "microsoft.network/frontdoors",
    "microsoft.cdn/profiles", "microsoft.cdn/profiles/afdendpoints",
    "microsoft.network/applicationgatewaywebapplicationfirewallpolicies",
    "microsoft.network/frontdoorwebapplicationfirewallpolicies",
]


def _types(lst):
    return "(" + ", ".join(f"'{t}'" for t in lst) + ")"


DATASETS = {
    "mgs": ("""resourcecontainers | where type =~ 'microsoft.management/managementgroups'
| project id, name, displayName=tostring(properties.displayName), parent=tostring(properties.details.parent.name)""", 1000),

    "subs": ("""resourcecontainers | where type =~ 'microsoft.resources/subscriptions'
| project id, subscriptionId, name, tenantId, state=tostring(properties.state), tags,
  chain=properties.managementGroupAncestorsChain""", 1000),

    "vnets": ("""resources | where type =~ 'microsoft.network/virtualnetworks'
| project id, name, subscriptionId, resourceGroup, location, tags,
  prefixes=properties.addressSpace.addressPrefixes, dns=properties.dhcpOptions.dnsServers,
  ddos=properties.enableDdosProtection, peerings=properties.virtualNetworkPeerings,
  nsubnets=array_length(properties.subnets)""", 500),

    "subnets": ("""resources | where type =~ 'microsoft.network/virtualnetworks'
| mv-expand s=properties.subnets limit 2000
| project vnetId=id, subscriptionId, id=tostring(s.id), name=tostring(s.name),
  prefix=coalesce(tostring(s.properties.addressPrefix), tostring(s.properties.addressPrefixes[0])),
  nsg=tostring(s.properties.networkSecurityGroup.id), rt=tostring(s.properties.routeTable.id),
  nat=tostring(s.properties.natGateway.id), delegations=s.properties.delegations,
  nip=array_length(s.properties.ipConfigurations), npe=array_length(s.properties.privateEndpoints),
  defaultOutbound=s.properties.defaultOutboundAccess
| order by id asc""", 1000),

    "routetables": ("""resources | where type =~ 'microsoft.network/routetables'
| project id, name, subscriptionId, resourceGroup, location, routes=properties.routes,
  subnets=properties.subnets, disableBgp=tobool(properties.disableBgpRoutePropagation)""", 500),

    "infra": (f"""resources | where type in~ {_types(INFRA_TYPES)}
| project id, name, type=tolower(type), subscriptionId, resourceGroup, location, tags, sku, properties""", 200),

    "dnslinks": ("""resources | where type =~ 'microsoft.network/privatednszones/virtualnetworklinks'
| project id, subscriptionId, zone=tostring(split(id, '/')[8]), vnet=tostring(properties.virtualNetwork.id),
  registration=tobool(properties.registrationEnabled)""", 1000),

    "pips": ("""resources | where type =~ 'microsoft.network/publicipaddresses'
| project id, name, subscriptionId, resourceGroup, location, tags, sku=tostring(sku.name),
  ip=tostring(properties.ipAddress), alloc=tostring(properties.publicIPAllocationMethod),
  ipconf=tostring(properties.ipConfiguration.id), nat=tostring(properties.natGateway.id),
  fqdn=tostring(properties.dnsSettings.fqdn), ddos=tostring(properties.ddosSettings.protectionMode)""", 1000),

    "nics": ("""resources | where type =~ 'microsoft.network/networkinterfaces'
| where tobool(properties.enableIPForwarding) or tostring(properties.ipConfigurations) contains 'publicIPAddresses'
| project id, name, subscriptionId, resourceGroup, location, vm=tostring(properties.virtualMachine.id),
  nsg=tostring(properties.networkSecurityGroup.id), fwd=tobool(properties.enableIPForwarding),
  ipcs=properties.ipConfigurations""", 500),

    "lbs": ("""resources | where type =~ 'microsoft.network/loadbalancers'
| project id, name, subscriptionId, resourceGroup, location, tags, sku=tostring(sku.name),
  fe=properties.frontendIPConfigurations, rules=properties.loadBalancingRules,
  natrules=properties.inboundNatRules, natpools=properties.inboundNatPools""", 300),

    "appgws": ("""resources | where type =~ 'microsoft.network/applicationgateways'
| project id, name, subscriptionId, resourceGroup, location, tags, sku=properties.sku,
  fe=properties.frontendIPConfigurations, ports=properties.frontendPorts, listeners=properties.httpListeners,
  pools=properties.backendAddressPools, rules=properties.requestRoutingRules,
  waf=properties.webApplicationFirewallConfiguration, policy=tostring(properties.firewallPolicy.id),
  gwip=properties.gatewayIPConfigurations, state=tostring(properties.operationalState)""", 100),

    "nsgs": ("""resources | where type =~ 'microsoft.network/networksecuritygroups'
| project id, name, subscriptionId, resourceGroup, location, rules=properties.securityRules,
  subnets=properties.subnets, nnic=array_length(properties.networkInterfaces)""", 300),

    "pes": ("""resources | where type =~ 'microsoft.network/privateendpoints'
| extend manual = array_length(properties.manualPrivateLinkServiceConnections) > 0
| extend c = iff(manual, properties.manualPrivateLinkServiceConnections[0], properties.privateLinkServiceConnections[0])
| project id, name, subscriptionId, resourceGroup, location, subnet=tostring(properties.subnet.id),
  target=tostring(c.properties.privateLinkServiceId), groups=c.properties.groupIds,
  status=tostring(c.properties.privateLinkServiceConnectionState.status), manual,
  ip=tostring(properties.customDnsConfigs[0].ipAddresses[0]), fqdn=tostring(properties.customDnsConfigs[0].fqdn)""", 1000),

    "paas": (f"""resources | where type in~ {_types(PAAS_TYPES)}
| extend p = properties
| project id, name, type=tolower(type), kind, subscriptionId, resourceGroup, location, tags, sku=tostring(sku.name),
  net=pack(
    'pna', coalesce(tostring(p.publicNetworkAccess), tostring(p.network.publicNetworkAccess), tostring(p.publicNetworkAccessForIngestion)),
    'acl', coalesce(p.networkAcls, p.networkRuleSet),
    'ipRules', p.ipRules, 'vnetFilter', p.isVirtualNetworkFilterEnabled, 'vnetRules', p.virtualNetworkRules,
    'blobPublic', p.allowBlobPublicAccess, 'aks', p.apiServerAccessProfile,
    'apimVnet', p.virtualNetworkType, 'apimPips', p.publicIPAddresses, 'apimPrivIps', p.privateIPAddresses,
    'hostNames', p.hostNames, 'vnetSubnet', p.virtualNetworkSubnetId, 'httpsOnly', p.httpsOnly,
    'rbac', p.enableRbacAuthorization, 'npe', array_length(p.privateEndpointConnections),
    'fqdn', coalesce(tostring(p.fullyQualifiedDomainName), tostring(p.vaultUri), tostring(p.defaultHostName),
                     tostring(p.gatewayUrl), tostring(p.fqdn), tostring(p.loginServer), tostring(p.documentEndpoint),
                     tostring(p.primaryEndpoints.blob), tostring(p.endpoint), tostring(p.hostName),
                     tostring(p.configuration.ingress.fqdn), tostring(p.ipAddress.fqdn), tostring(p.ipAddress.ip),
                     tostring(p.defaultHostname), tostring(p.uri), tostring(p.accountEndpoint), tostring(p.endpoints.catalog)),
    'redisNonSsl', p.enableNonSslPort, 'dbxNoPublicIp', p.parameters.enableNoPublicIp.value,
    'acaInternal', p.vnetConfiguration.internal, 'state', tostring(p.state),
    'minTls', coalesce(tostring(p.minimumTlsVersion), tostring(p.minimalTlsVersion)),
    'customerId', p.customerId, 'pnaQuery', p.publicNetworkAccessForQuery,
    'inboundIpRules', p.inboundIpRules, 'iotRules', p.networkRuleSets, 'iotIpFilter', p.ipFilterRules,
    'kustoRanges', p.allowedIpRangeList, 'batchAcc', p.networkProfile.accountAccess, 'pubsubAcl', p.networkACLs,
    'miPublic', p.publicDataEndpointEnabled, 'aciIp', p.ipAddress, 'aciSubnets', p.subnetIds,
    'acaIngress', p.configuration.ingress, 'acaEnvId', coalesce(tostring(p.managedEnvironmentId), tostring(p.environmentId)),
    'hdiNet', p.networkProperties, 'springNet', p.networkProfile)""", 1000),
}
