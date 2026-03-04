import { useState, useEffect, ChangeEvent } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import { Label } from "../ui/label";
import { Input } from "../ui/input";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { Separator } from "../ui/separator";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { Badge } from "../ui/badge";
import { Store, FileText, Receipt, Calendar, Upload, X } from "lucide-react";
import { useRestaurant } from "../../contexts/RestaurantContext";
import * as api from "../../services/api";
import { getPrinters, isElectronApp } from "../../utils/electronPrinter";

export function SettingsPage() {
  const { kotConfig, updateKotConfig, billConfig, updateBillConfig } = useRestaurant();
  const [restaurantName, setRestaurantName] = useState("");
  const [ownerName, setOwnerName] = useState("");
  const [address, setAddress] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [gstin, setGstin] = useState("");
  const [currency, setCurrency] = useState("INR");
  const [taxRate, setTaxRate] = useState("5");
  const [restaurantCode, setRestaurantCode] = useState("");
  
  // Logo state
  const [isUploadingLogo, setIsUploadingLogo] = useState(false);
  const [hasLogo, setHasLogo] = useState(false);
  
  // Subscription state
  const [subscriptionPlan, setSubscriptionPlan] = useState<number | null>(null);
  const [subscriptionPlanType, setSubscriptionPlanType] = useState<string>("");
  const [subscriptionEndDate, setSubscriptionEndDate] = useState<string | null>(null);
  const [subscriptionStatus, setSubscriptionStatus] = useState<string>("");
  const [daysRemaining, setDaysRemaining] = useState<number>(0);
  

  const [availablePrinters, setAvailablePrinters] = useState<string[]>([]);
  const [isLoadingPrinters, setIsLoadingPrinters] = useState(false);
  const [printerLoadError, setPrinterLoadError] = useState<string | null>(null);
  const runningInElectron = isElectronApp();

  const loadPrinters = async () => {
    if (!runningInElectron) {
      setAvailablePrinters([]);
      setPrinterLoadError(null);
      return;
    }

    setIsLoadingPrinters(true);
    setPrinterLoadError(null);

    try {
      const printers = await getPrinters();
      const printerNames = printers.map((p) => p.name).filter(Boolean);
      setAvailablePrinters(printerNames);
    } catch (error) {
      console.error("Failed to load printers:", error);
      setAvailablePrinters([]);
      setPrinterLoadError("Failed to load printers from Windows.");
    } finally {
      setIsLoadingPrinters(false);
    }
  };

  // Thermal printer paper sizes
  const paperSizes = [
    { value: "58mm", label: "58mm (2.3\") - Small Receipt" },
    { value: "80mm", label: "80mm (3.1\") - Standard Receipt" },
    { value: "112mm", label: "112mm (4.4\") - Large Receipt" }
  ];
  // Load restaurant settings from API on component mount
  useEffect(() => {
    loadRestaurantSettings();
    loadSubscriptionInfo();
    loadLogo();
    loadPrinters();
  }, []);

  const loadLogo = async () => {
    try {
      await api.getLogo();
      setHasLogo(true);
    } catch (error) {
      // Logo not found, ignore
      setHasLogo(false);
      console.log("No logo configured");
    }
  };

  const loadRestaurantSettings = async () => {
    try {
      const settings = await api.getRestaurantSettings();
      setRestaurantName(settings.restaurantName);
      setOwnerName(settings.ownerName || "");
      setAddress(settings.address || "");
      setPhone(settings.phone || "");
      setEmail(settings.email || "");
      setGstin(settings.gstin || "");
      setCurrency(settings.currency);
      setTaxRate(settings.taxRate.toString());
      setRestaurantCode(settings.restaurantCode || settings.waiterLoginCode || "");
    } catch (error) {
      console.error("Error loading restaurant settings:", error);
    }
  };

  const loadSubscriptionInfo = async () => {
    try {
      // Check subscription status first
      await api.checkSubscription();
      
      // Get current user to fetch restaurant details
      const userData = await api.getCurrentUser();
      if (userData.restaurant) {
        setSubscriptionPlan(userData.restaurant.subscriptionPlan || null);
        setSubscriptionPlanType(userData.restaurant.subscriptionPlanType || "");
        setSubscriptionEndDate(userData.restaurant.subscriptionEndDate || null);
        setSubscriptionStatus(userData.restaurant.subscriptionStatus || "");
        
        // Calculate days remaining
        if (userData.restaurant.subscriptionEndDate) {
          const endDate = new Date(userData.restaurant.subscriptionEndDate);
          const today = new Date();
          const diffTime = endDate.getTime() - today.getTime();
          const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
          setDaysRemaining(diffDays);
        }
      }
    } catch (error) {
      console.error("Error loading subscription info:", error);
    }
  };

  const formatSubscriptionPlan = () => {
    if (!subscriptionPlan || !subscriptionPlanType) return 'N/A';
    if (subscriptionPlanType === 'day') {
      return `${subscriptionPlan} Day${subscriptionPlan > 1 ? 's' : ''}`;
    }
    return `${subscriptionPlan} Month${subscriptionPlan > 1 ? 's' : ''}`;
  };

  const handleSave = () => {
    alert("Settings saved successfully!");
  };

  const handleLogoUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    // Validate file type
    if (!file.type.startsWith('image/')) {
      alert('Please select a valid image file');
      return;
    }

    // Validate file size (max 5MB)
    if (file.size > 5 * 1024 * 1024) {
      alert('Image size should be less than 5MB');
      return;
    }

    setIsUploadingLogo(true);

    try {
      // Convert image to base64
      const reader = new FileReader();
      reader.onload = async (event) => {
        const base64Data = event.target?.result as string;
        
        try {
          console.log('Uploading logo to server...');
          // Upload to server
          const response = await api.uploadLogo(base64Data);
          console.log('Logo upload response:', response);
          
          // Mark as having logo
          setHasLogo(true);
          
          // Update bill config to refresh context
          const updatedConfig = await api.getBillConfig();
          updateBillConfig(updatedConfig);
          
          alert('Logo uploaded successfully!');
          
          // Reset file input
          e.target.value = '';
        } catch (error: any) {
          console.error('Error uploading logo:', error);
          const errorMessage = error?.message || 'Unknown error occurred';
          alert(`Failed to upload logo: ${errorMessage}

Please check:
1. Backend server is running
2. You are logged in
3. Check browser console for details`);
        } finally {
          setIsUploadingLogo(false);
        }
      };
      reader.readAsDataURL(file);
    } catch (error) {
      console.error('Error reading file:', error);
      alert('Failed to read image file');
      setIsUploadingLogo(false);
    }
  };

  const handleRemoveLogo = async () => {
    try {
      // Update config to remove logo
      await updateBillConfig({ ...billConfig, logoPath: null });
      setHasLogo(false);
      alert('Logo removed successfully!');
    } catch (error) {
      console.error('Error removing logo:', error);
      alert('Failed to remove logo');
    }
  };

  return (
    <div className="h-full overflow-y-auto">
      <div className="p-6 max-w-screen-xl mx-auto">
      <div className="mb-6">
        <h2 className="text-gray-900 mb-2">Settings</h2>
        <p className="text-muted-foreground">Manage your restaurant and system preferences</p>
      </div>

      <Tabs defaultValue="restaurant" className="space-y-6">
        <TabsList className="grid w-full grid-cols-4">
          <TabsTrigger value="restaurant">
            <Store className="size-4 mr-2" />
            Restaurant
          </TabsTrigger>
          <TabsTrigger value="kot">
            <FileText className="size-4 mr-2" />
            KOT
          </TabsTrigger>
          <TabsTrigger value="bill">
            <Receipt className="size-4 mr-2" />
            Bill
          </TabsTrigger>
          <TabsTrigger value="subscription">
            <Calendar className="size-4 mr-2" />
            Subscription
          </TabsTrigger>
        </TabsList>

        {/* KOT Configuration */}
        <TabsContent value="kot">
          <Card>
            <CardHeader>
              <CardTitle>KOT Configuration</CardTitle>
              <CardDescription>
                Configure Kitchen Order Ticket printing preferences
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="flex items-center justify-between">
                <div className="space-y-0.5">
                  <Label>Print by Department</Label>
                  <p className="text-muted-foreground">
                    Print separate KOT for each department (Kitchen, Bar, etc.)
                  </p>
                </div>
                <Switch
                  checked={kotConfig.printByDepartment}
                  onCheckedChange={(checked: boolean) => updateKotConfig({ ...kotConfig, printByDepartment: checked })}
                />
              </div>

              <Separator />

              <div className="space-y-2">
                <Label htmlFor="kot-copies">Number of KOT Copies</Label>
                <p className="text-muted-foreground mb-2">
                  How many copies of each KOT should be printed
                </p>
                <Select 
                  value={kotConfig.numberOfCopies.toString()} 
                  onValueChange={(value: string) => updateKotConfig({ ...kotConfig, numberOfCopies: parseInt(value) })}
                >
                  <SelectTrigger id="kot-copies">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="1">1 copy</SelectItem>
                    <SelectItem value="2">2 copies</SelectItem>
                    <SelectItem value="3">3 copies</SelectItem>
                    <SelectItem value="4">4 copies</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <Separator />

              <div className="space-y-2">
                <Label htmlFor="kot-printer">Select Printer</Label>
                <p className="text-muted-foreground mb-2">
                  Choose the printer for kitchen order tickets
                </p>
                <div className="flex items-center justify-between gap-3 mb-2">
                  <p className="text-xs text-muted-foreground">
                    {!runningInElectron
                      ? "Printer discovery works in the Windows desktop app."
                      : isLoadingPrinters
                        ? "Loading connected printers..."
                        : printerLoadError
                          ? printerLoadError
                          : `${availablePrinters.length} printer(s) detected on this computer.`}
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={loadPrinters}
                    disabled={!runningInElectron || isLoadingPrinters}
                  >
                    Refresh
                  </Button>
                </div>
                <Select 
                  value={kotConfig.selectedPrinter || "none"} 
                  onValueChange={(value: string) => updateKotConfig({ ...kotConfig, selectedPrinter: value === "none" ? null : value })}
                >
                  <SelectTrigger id="kot-printer">
                    <SelectValue placeholder="Select printer" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">None</SelectItem>
                    {kotConfig.selectedPrinter && !availablePrinters.includes(kotConfig.selectedPrinter) && (
                      <SelectItem value={kotConfig.selectedPrinter}>
                        {kotConfig.selectedPrinter} (Saved)
                      </SelectItem>
                    )}
                    {availablePrinters.map((printer) => (
                      <SelectItem key={printer} value={printer}>
                        {printer}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <Separator />

              <div className="space-y-2">
                <Label htmlFor="kot-paper-size">Thermal Printer Paper Size</Label>
                <p className="text-muted-foreground mb-2">
                  Select the paper size for your thermal printer
                </p>
                <Select 
                  value={kotConfig.paperSize || "80mm"} 
                  onValueChange={(value: string) => updateKotConfig({ ...kotConfig, paperSize: value })}
                >
                  <SelectTrigger id="kot-paper-size">
                    <SelectValue placeholder="Select paper size" />
                  </SelectTrigger>
                  <SelectContent>
                    {paperSizes.map((size) => (
                      <SelectItem key={size.value} value={size.value}>
                        {size.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <Separator />

              <div className="p-4 bg-blue-50 rounded-lg border border-blue-200">
                <p className="text-blue-900 mb-2">Current Settings:</p>
                <div className="text-blue-700 space-y-1">
                  <div>• Department-wise printing: {kotConfig.printByDepartment ? 'Enabled' : 'Disabled'}</div>
                  <div>• Copies per KOT: {kotConfig.numberOfCopies}</div>
                  <div>• Selected Printer: {kotConfig.selectedPrinter || 'None'}</div>
                  <div>• Paper Size: {kotConfig.paperSize || '80mm'}</div>
                  <div>• KOT Layout: Fixed custom format</div>
                </div>
              </div>

              <Button 
                onClick={handleSave}
                className="text-white transition-all"
                style={{ backgroundColor: '#6D9773' }}
                onMouseEnter={(e: any) => e.currentTarget.style.backgroundColor = '#5A7F61'}
                onMouseLeave={(e: any) => e.currentTarget.style.backgroundColor = '#6D9773'}
              >
                Save KOT Settings
              </Button>
            </CardContent>
          </Card>
        </TabsContent>

        {/* Bill Configuration */}
        <TabsContent value="bill">
          <Card>
            <CardHeader>
              <CardTitle>Bill Configuration</CardTitle>
              <CardDescription>
                Configure automatic bill printing preferences
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="flex items-center justify-between">
                <div className="space-y-0.5">
                  <Label>Auto-print for Dine-In</Label>
                  <p className="text-muted-foreground">
                    Automatically print bill after order is placed for dine-in
                  </p>
                </div>
                <Switch
                  checked={billConfig.autoPrintDineIn}
                  onCheckedChange={(checked: boolean) => updateBillConfig({ ...billConfig, autoPrintDineIn: checked })}
                />
              </div>

              <Separator />

              <div className="flex items-center justify-between">
                <div className="space-y-0.5">
                  <Label>Auto-print for Takeaway</Label>
                  <p className="text-muted-foreground">
                    Automatically print bill after order is placed for takeaway
                  </p>
                </div>
                <Switch
                  checked={billConfig.autoPrintTakeaway}
                  onCheckedChange={(checked: boolean) => updateBillConfig({ ...billConfig, autoPrintTakeaway: checked })}
                />
              </div>

              <Separator />

              <div className="space-y-2">
                <Label htmlFor="bill-printer">Select Printer</Label>
                <p className="text-muted-foreground mb-2">
                  Choose the printer for customer bills
                </p>
                <div className="flex items-center justify-between gap-3 mb-2">
                  <p className="text-xs text-muted-foreground">
                    {!runningInElectron
                      ? "Printer discovery works in the Windows desktop app."
                      : isLoadingPrinters
                        ? "Loading connected printers..."
                        : printerLoadError
                          ? printerLoadError
                          : `${availablePrinters.length} printer(s) detected on this computer.`}
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={loadPrinters}
                    disabled={!runningInElectron || isLoadingPrinters}
                  >
                    Refresh
                  </Button>
                </div>
                <Select 
                  value={billConfig.selectedPrinter || "none"} 
                  onValueChange={(value: string) => updateBillConfig({ ...billConfig, selectedPrinter: value === "none" ? null : value })}
                >
                  <SelectTrigger id="bill-printer">
                    <SelectValue placeholder="Select printer" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">None</SelectItem>
                    {billConfig.selectedPrinter && !availablePrinters.includes(billConfig.selectedPrinter) && (
                      <SelectItem value={billConfig.selectedPrinter}>
                        {billConfig.selectedPrinter} (Saved)
                      </SelectItem>
                    )}
                    {availablePrinters.map((printer) => (
                      <SelectItem key={printer} value={printer}>
                        {printer}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <Separator />

              <div className="space-y-2">
                <Label htmlFor="bill-paper-size">Thermal Printer Paper Size</Label>
                <p className="text-muted-foreground mb-2">
                  Select the paper size for your thermal printer
                </p>
                <Select 
                  value={billConfig.paperSize || "80mm"} 
                  onValueChange={(value: string) => updateBillConfig({ ...billConfig, paperSize: value })}
                >
                  <SelectTrigger id="bill-paper-size">
                    <SelectValue placeholder="Select paper size" />
                  </SelectTrigger>
                  <SelectContent>
                    {paperSizes.map((size) => (
                      <SelectItem key={size.value} value={size.value}>
                        {size.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <Separator />

              <div className="space-y-4">
                <Label>Restaurant Logo</Label>
                <p className="text-muted-foreground mb-2">
                  Upload a PNG logo to display on bills (max 5MB)
                </p>
                
                <div className="flex items-center gap-4">
                  <div className="flex-1">
                    <Input
                      type="file"
                      accept="image/png,image/jpeg,image/jpg"
                      onChange={handleLogoUpload}
                      disabled={isUploadingLogo}
                      className="cursor-pointer"
                      id="logo-upload"
                    />
                  </div>
                  
                  {hasLogo && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={handleRemoveLogo}
                      className="text-red-600 hover:text-red-700"
                    >
                      <X className="size-4 mr-2" />
                      Remove Logo
                    </Button>
                  )}
                </div>
                
                {hasLogo && (
                  <p className="text-sm text-green-600">
                    ✓ Logo uploaded successfully
                  </p>
                )}
                
                {isUploadingLogo && (
                  <p className="text-sm text-blue-600">
                    Uploading logo...
                  </p>
                )}
              </div>

              <Separator />

              <div className="flex items-center justify-between">
                <div className="space-y-0.5">
                  <Label>Display Logo in Header</Label>
                  <p className="text-muted-foreground">
                    Show the logo at the top of bills along with restaurant details
                  </p>
                </div>
                <Switch
                  checked={billConfig.displayLogoInHeader ?? true}
                  onCheckedChange={(checked: boolean) => updateBillConfig({ ...billConfig, displayLogoInHeader: checked })}
                  disabled={!hasLogo}
                />
              </div>

              <Separator />

              <div className="p-4 bg-green-50 rounded-lg border border-green-200">
                <p className="text-green-900 mb-2">Current Settings:</p>
                <div className="text-green-700 space-y-1">
                  <div>• Dine-In auto-print: {billConfig.autoPrintDineIn ? 'Enabled' : 'Disabled'}</div>
                  <div>• Takeaway auto-print: {billConfig.autoPrintTakeaway ? 'Enabled' : 'Disabled'}</div>
                  <div>• Selected Printer: {billConfig.selectedPrinter || 'None'}</div>
                  <div>• Paper Size: {billConfig.paperSize || '80mm'}</div>
                  <div>• Bill Layout: Fixed custom format</div>
                  <div>• Logo: {hasLogo ? 'Uploaded' : 'Not uploaded'}</div>
                  <div>• Display Logo in Header: {billConfig.displayLogoInHeader ? 'Enabled' : 'Disabled'}</div>
                </div>
              </div>

              <Button 
                onClick={handleSave}
                className="text-white transition-all"
                style={{ backgroundColor: '#6D9773' }}
                onMouseEnter={(e: any) => e.currentTarget.style.backgroundColor = '#5A7F61'}
                onMouseLeave={(e: any) => e.currentTarget.style.backgroundColor = '#6D9773'}
              >
                Save Bill Settings
              </Button>
            </CardContent>
          </Card>
        </TabsContent>

        {/* Restaurant Settings */}
        <TabsContent value="restaurant">
          <Card>
            <CardHeader>
              <CardTitle>Restaurant Information</CardTitle>
              <CardDescription>
                Restaurant details are managed by admin and shown here as read-only
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="space-y-2">
                <Label htmlFor="restaurant-name">Restaurant Name</Label>
                <Input
                  id="restaurant-name"
                  value={restaurantName}
                  readOnly
                  disabled
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="owner-name">Owner Name</Label>
                <Input
                  id="owner-name"
                  value={ownerName}
                  readOnly
                  disabled
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="address">Address</Label>
                <Input
                  id="address"
                  value={address}
                  readOnly
                  disabled
                  placeholder="123 Main St, City, State 12345"
                />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label htmlFor="phone">Phone Number</Label>
                  <Input
                    id="phone"
                    type="tel"
                    value={phone}
                    readOnly
                    disabled
                    placeholder="+1 (555) 123-4567"
                  />
                </div>

                <div className="space-y-2">
                  <Label htmlFor="email">Email Address</Label>
                  <Input
                    id="email"
                    type="email"
                    value={email}
                    readOnly
                    disabled
                    placeholder="restaurant@example.com"
                  />
                </div>
              </div>

              <div className="space-y-2">
                <Label htmlFor="gstin">GSTIN</Label>
                <Input
                  id="gstin"
                  value={gstin}
                  readOnly
                  disabled
                  placeholder="22AAAAA0000A1Z5"
                />
                <p className="text-xs text-muted-foreground">
                  Goods and Services Tax Identification Number
                </p>
              </div>

              <div className="space-y-2">
                <Label htmlFor="restaurant-code">Restaurant Code</Label>
                <Input
                  id="restaurant-code"
                  value={restaurantCode}
                  readOnly
                  disabled
                  placeholder="Auto-generated"
                />
                <p className="text-xs text-muted-foreground">
                  Local restaurant identifier for this installation.
                </p>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label htmlFor="currency">Currency</Label>
                  <Select value={currency} disabled>
                    <SelectTrigger id="currency">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="INR">INR (₹)</SelectItem>
                      <SelectItem value="USD">USD ($)</SelectItem>
                      <SelectItem value="EUR">EUR (€)</SelectItem>
                      <SelectItem value="GBP">GBP (£)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="space-y-2">
                <Label htmlFor="gst-rate">GST Rate</Label>
                <Select value={taxRate} disabled>
                  <SelectTrigger id="gst-rate">
                    <SelectValue placeholder="Select GST rate" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="0">0% - No GST</SelectItem>
                    <SelectItem value="0.1">0.1% - Securities Transaction Tax</SelectItem>
                    <SelectItem value="0.25">0.25% - Rough Diamond</SelectItem>
                    <SelectItem value="3">3% - Gold, Silver</SelectItem>
                    <SelectItem value="5">5% - Essential Goods</SelectItem>
                    <SelectItem value="12">12% - Standard Goods</SelectItem>
                    <SelectItem value="18">18% - Most Services</SelectItem>
                    <SelectItem value="28">28% - Luxury Items</SelectItem>
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  Select the applicable GST rate for your bills
                </p>
              </div>

              <Separator />
            </CardContent>
          </Card>
        </TabsContent>

        {/* Subscription Settings */}
        <TabsContent value="subscription">
          <Card>
            <CardHeader>
              <CardTitle>Subscription Details</CardTitle>
              <CardDescription>
                View your subscription information and expiry status
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              {/* Restaurant Name */}
              <div className="space-y-2">
                <Label className="text-gray-500">Restaurant Name</Label>
                <p className="text-lg font-medium text-gray-900">{restaurantName || 'N/A'}</p>
              </div>

              <Separator />

              {/* Subscription Plan */}
              <div className="space-y-2">
                <Label className="text-gray-500">Subscription Plan</Label>
                <div className="flex items-center gap-3">
                  <p className="text-lg font-medium text-gray-900">{formatSubscriptionPlan()}</p>
                  <Badge 
                    className={`${
                      subscriptionStatus === 'expired' ? 'bg-red-100 text-red-800' :
                      subscriptionStatus === 'hold' ? 'bg-yellow-100 text-yellow-800' :
                      'bg-green-100 text-green-800'
                    }`}
                  >
                    {subscriptionStatus === 'expired' ? 'Expired' :
                     subscriptionStatus === 'hold' ? 'On Hold' : 'Active'}
                  </Badge>
                </div>
              </div>

              <Separator />

              {/* Expiry Date */}
              <div className="space-y-2">
                <Label className="text-gray-500">Expiry Date</Label>
                <p className="text-lg font-medium text-gray-900">
                  {subscriptionEndDate 
                    ? new Date(subscriptionEndDate).toLocaleDateString('en-US', { 
                        year: 'numeric', 
                        month: 'long', 
                        day: 'numeric' 
                      })
                    : 'N/A'
                  }
                </p>
              </div>

              <Separator />

              {/* Days Remaining / Expired */}
              <div className="space-y-2">
                <Label className="text-gray-500">
                  {daysRemaining >= 0 ? 'Days Remaining' : 'Days Expired'}
                </Label>
                <div className="flex items-baseline gap-2">
                  <p className={`text-4xl font-bold ${
                    daysRemaining < 0 ? 'text-red-600' :
                    daysRemaining <= 7 ? 'text-yellow-600' :
                    'text-green-600'
                  }`}>
                    {Math.abs(daysRemaining)}
                  </p>
                  <p className="text-lg text-gray-500">days</p>
                </div>
                {daysRemaining < 0 && (
                  <p className="text-sm text-red-600 mt-2">
                    Your subscription has expired. Please contact your administrator to renew.
                  </p>
                )}
                {daysRemaining >= 0 && daysRemaining <= 7 && (
                  <p className="text-sm text-yellow-600 mt-2">
                    Your subscription is expiring soon. Please contact your administrator to renew.
                  </p>
                )}
              </div>

              <Separator />

              {/* Subscription Info Card */}
              <div className={`p-6 rounded-lg border ${
                daysRemaining < 0 ? 'bg-red-50 border-red-200' :
                daysRemaining <= 7 ? 'bg-yellow-50 border-yellow-200' :
                'bg-green-50 border-green-200'
              }`}>
                <div className="space-y-3">
                  <div className="flex justify-between items-center">
                    <span className={`font-medium ${
                      daysRemaining < 0 ? 'text-red-900' :
                      daysRemaining <= 7 ? 'text-yellow-900' :
                      'text-green-900'
                    }`}>Restaurant:</span>
                    <span className={`${
                      daysRemaining < 0 ? 'text-red-700' :
                      daysRemaining <= 7 ? 'text-yellow-700' :
                      'text-green-700'
                    }`}>{restaurantName || 'N/A'}</span>
                  </div>
                  <div className="flex justify-between items-center">
                    <span className={`font-medium ${
                      daysRemaining < 0 ? 'text-red-900' :
                      daysRemaining <= 7 ? 'text-yellow-900' :
                      'text-green-900'
                    }`}>Plan:</span>
                    <span className={`${
                      daysRemaining < 0 ? 'text-red-700' :
                      daysRemaining <= 7 ? 'text-yellow-700' :
                      'text-green-700'
                    }`}>{formatSubscriptionPlan()}</span>
                  </div>
                  <div className="flex justify-between items-center">
                    <span className={`font-medium ${
                      daysRemaining < 0 ? 'text-red-900' :
                      daysRemaining <= 7 ? 'text-yellow-900' :
                      'text-green-900'
                    }`}>Status:</span>
                    <span className={`${
                      daysRemaining < 0 ? 'text-red-700' :
                      daysRemaining <= 7 ? 'text-yellow-700' :
                      'text-green-700'
                    }`}>
                      {subscriptionStatus === 'expired' ? 'Expired' :
                       subscriptionStatus === 'hold' ? 'On Hold' : 'Active'}
                    </span>
                  </div>
                  <div className="flex justify-between items-center">
                    <span className={`font-medium ${
                      daysRemaining < 0 ? 'text-red-900' :
                      daysRemaining <= 7 ? 'text-yellow-900' :
                      'text-green-900'
                    }`}>Expires:</span>
                    <span className={`${
                      daysRemaining < 0 ? 'text-red-700' :
                      daysRemaining <= 7 ? 'text-yellow-700' :
                      'text-green-700'
                    }`}>
                      {subscriptionEndDate 
                        ? new Date(subscriptionEndDate).toLocaleDateString()
                        : 'N/A'
                      }
                    </span>
                  </div>
                </div>
              </div>

              {daysRemaining < 0 && (
                <div className="p-4 bg-red-100 border border-red-300 rounded-lg">
                  <p className="text-red-900 font-medium mb-2">Subscription Expired</p>
                  <p className="text-red-700 text-sm">
                    Your subscription has expired {Math.abs(daysRemaining)} days ago. 
                    Please contact your administrator immediately to renew your subscription and restore access.
                  </p>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Account Settings - REMOVED */}
        {/* Notification Settings - REMOVED */}
        {/* Billing Settings - REMOVED */}
      </Tabs>
      </div>
      </div>
    );
}



